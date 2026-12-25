use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::{BoxFuture, FutureExt, pending};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, error::SendError, unbounded_channel};
use tokio::sync::oneshot;
use tokio::time::{Instant, interval, sleep_until, timeout};

use super::hub::{Hub, Task, Watch};
use super::tape::{Marks, Tape};
use super::topic::{Event, Live};
use crate::contract::{
    ApiError, Channel, ChannelKind, DataType, ErrorCode, FOOTPRINT_MAX_BARS, Footprint, FootprintBar, Instrument,
    Status, StreamKind, StreamMode, Timeframe, Trade, Trades, TsPrecision, TsUs,
};
use crate::market::{Answer, Pick, Registry};

/// Changes go out together, not trade by trade.
const FLUSH: Duration = Duration::from_millis(250);
/// The trades are followed on for this long after the last footprint of them was closed.
const GRACE: Duration = Duration::from_secs(300);
const HOUSEKEEPING: Duration = Duration::from_secs(5);
/// How long a read waits for the first trades.
const FIRST_TRADES: Duration = Duration::from_secs(10);
const RECENT_TRADES: usize = 1000;
const MAX_FEEDS: usize = 50;

/// Footprints of all timeframes, added up from one stream of trades per symbol.
#[derive(Default)]
pub struct Footprints {
    /// By the topic of the trades. Locked before the hub, never after it.
    feeds: Mutex<HashMap<String, Feed>>,
}

struct Feed {
    asks: UnboundedSender<Ask>,
    /// Since when nobody wants its footprints.
    idle_since: IdleSince,
    _task: Task,
}

type IdleSince = Arc<Mutex<Option<Instant>>>;

enum Ask {
    Follow { timeframe: Timeframe, out: UnboundedSender<Event> },
    Read(Reader),
}

struct Reader {
    timeframe: Timeframe,
    limit: usize,
    /// Until the recent trades are in.
    wait: bool,
    reply: oneshot::Sender<Answer<(Footprint, String)>>,
}

impl Footprints {
    /// The footprint of a channel: the source, the whole footprint, then its changes.
    pub fn follow(&self, hub: &Arc<Hub>, channel: &Channel, timeframe: Timeframe) -> Answer<UnboundedReceiver<Event>> {
        let (out, events) = unbounded_channel();
        self.ask(hub, channel, Ask::Follow { timeframe, out })?;
        Ok(events)
    }

    pub async fn read(
        &self,
        hub: &Arc<Hub>,
        channel: &Channel,
        timeframe: Timeframe,
        limit: usize,
    ) -> Answer<(Footprint, String)> {
        let ask = |wait| {
            let (reply, answer) = oneshot::channel();
            self.ask(hub, channel, Ask::Read(Reader { timeframe, limit, wait, reply })).map(|()| answer)
        };
        let answer = match timeout(FIRST_TRADES, ask(true)?).await {
            Ok(answer) => answer,
            Err(_) => ask(false)?.await,
        };
        answer.unwrap_or_else(|_| Err(no_trades_yet(&channel.at)))
    }

    /// Passes the wish to the feed of the trades; starts the feed when there is none.
    fn ask(&self, hub: &Arc<Hub>, channel: &Channel, ask: Ask) -> Answer<()> {
        let trades = Channel { kind: ChannelKind::Stream(StreamKind::Trades), ..channel.clone() };
        let key = trades.topic();
        let mut feeds = self.feeds.lock().unwrap_or_else(PoisonError::into_inner);
        let ask = match feeds.get(&key) {
            Some(feed) => {
                set(&feed.idle_since, None);
                match feed.asks.send(ask) {
                    Ok(()) => return Ok(()),
                    Err(SendError(ask)) => ask,
                }
            }
            None => ask,
        };
        make_room(&mut feeds)?;
        let tally = Tally::new(trades.clone());
        let watch = hub.watch(trades)?;
        let (asks, inbox) = unbounded_channel();
        let _ = asks.send(ask);
        let idle_since = IdleSince::default();
        let task = Task(tokio::spawn(tally.run(Arc::clone(&hub.registry), watch, inbox, Arc::clone(&idle_since))));
        feeds.insert(key, Feed { asks, idle_since, _task: task });
        Ok(())
    }
}

fn set(idle_since: &IdleSince, to: Option<Instant>) {
    *idle_since.lock().unwrap_or_else(PoisonError::into_inner) = to;
}

/// Lets the feed go that nobody has wanted for the longest time.
fn make_room(feeds: &mut HashMap<String, Feed>) -> Answer<()> {
    feeds.retain(|_, feed| !feed.asks.is_closed());
    if feeds.len() < MAX_FEEDS {
        return Ok(());
    }
    let idle = feeds.iter().filter_map(|(key, feed)| {
        let since = *feed.idle_since.lock().unwrap_or_else(PoisonError::into_inner);
        Some((since?, key.clone()))
    });
    let Some((_, key)) = idle.min() else {
        let message = "this server follows as many footprints as it can; close one and try again";
        return Err(ApiError::with(ErrorCode::RateLimited, message));
    };
    feeds.remove(&key);
    Ok(())
}

fn no_trades_yet(at: &Instrument) -> ApiError {
    let message = format!("no trades of {} from {} yet; try again", at.symbol, at.exchange);
    ApiError::with(ErrorCode::UpstreamUnavailable, message)
}

struct Follower {
    timeframe: Timeframe,
    out: UnboundedSender<Event>,
    /// What changed since the last message.
    marks: Marks,
    /// It needs the whole footprint, not the changes.
    replace: bool,
}

/// The trades of one symbol and everybody who wants them as a footprint.
struct Tally {
    channel: Channel,
    tape: Tape,
    precision: TsPrecision,
    live: Option<Live>,
    down: Option<Status>,
    /// Trades up to this time are on the tape or were never asked for.
    from: TsUs,
    /// The first trade that came by itself; those before it have to be read.
    until: TsUs,
    /// The recent trades were read, or cannot be.
    settled: bool,
    followers: Vec<Follower>,
    readers: Vec<Reader>,
    flush_at: Option<Instant>,
}

type Recent = Answer<(Trades, Live)>;

/// Takes the read out when it ends; waits for ever without one.
async fn finished(reading: &mut Option<BoxFuture<'static, Recent>>) -> Recent {
    let recent = match reading {
        Some(reading) => reading.await,
        None => pending().await,
    };
    *reading = None;
    recent
}

impl Tally {
    fn new(channel: Channel) -> Self {
        Self {
            channel,
            tape: Tape::new(),
            precision: TsPrecision::Ms,
            live: None,
            down: None,
            from: TsUs::MIN,
            until: TsUs::MAX,
            settled: false,
            followers: Vec::new(),
            readers: Vec::new(),
            flush_at: None,
        }
    }

    async fn run(
        mut self,
        registry: Arc<Registry>,
        mut trades: Watch,
        mut asks: UnboundedReceiver<Ask>,
        idle_since: IdleSince,
    ) {
        let mut reading = Some(self.read_recent(&registry));
        let mut read_again = false;
        let mut housekeeping = interval(HOUSEKEEPING);
        loop {
            let flush_at = self.flush_at;
            tokio::select! {
                ask = asks.recv() => match ask {
                    Some(ask) => self.take(ask),
                    None => return,
                },
                event = trades.events.recv() => match event {
                    Some(Event::Live(live)) => {
                        self.go_live(live);
                        read_again = true;
                    }
                    Some(Event::Trades(trades)) => self.add_live(&trades),
                    Some(Event::Retrying(status)) => {
                        self.tell(|| Event::Retrying(status.clone()));
                        self.down = Some(status);
                    }
                    Some(Event::Failed(error)) => return self.fail(&error),
                    Some(Event::Footprint { .. } | Event::Price(_)) => {}
                    None => return,
                },
                recent = finished(&mut reading) => self.add_recent(recent),
                () = sleep_until(flush_at.unwrap_or_else(Instant::now)), if flush_at.is_some() => self.flush(),
                _ = housekeeping.tick() => {
                    self.followers.retain(|follower| !follower.out.is_closed());
                    self.readers.retain(|reader| !reader.reply.is_closed());
                    if self.followers.is_empty() && self.readers.is_empty() && asks.is_empty() {
                        let mut since = idle_since.lock().unwrap_or_else(PoisonError::into_inner);
                        if since.get_or_insert_with(Instant::now).elapsed() >= GRACE {
                            return;
                        }
                    }
                }
            }
            if read_again && reading.is_none() {
                read_again = false;
                reading = Some(self.read_recent(&registry));
            }
        }
    }

    fn take(&mut self, ask: Ask) {
        match ask {
            Ask::Follow { timeframe, out } => {
                let empty = self.tape.last_us().is_none();
                let live = self.live.clone().map(Event::Live);
                let data = (!empty).then(|| self.footprint(timeframe, self.tape.bars(timeframe, FOOTPRINT_MAX_BARS)));
                let data = data.map(|data| Event::Footprint { data, snapshot: true });
                let down = self.down.clone().map(Event::Retrying);
                for event in live.into_iter().chain(data).chain(down) {
                    let _ = out.send(event);
                }
                self.followers.push(Follower { timeframe, out, marks: Marks::new(), replace: empty });
            }
            Ask::Read(reader) if reader.wait && !self.settled => self.readers.push(reader),
            Ask::Read(reader) => self.answer(reader),
        }
    }

    fn answer(&self, Reader { timeframe, limit, reply, .. }: Reader) {
        let answer = match (&self.live, &self.down) {
            (Some(live), _) => Ok((self.footprint(timeframe, self.tape.bars(timeframe, limit)), live.provider.clone())),
            (None, Some(Status { error: Some(error), .. })) => Err(error.clone()),
            (None, _) => Err(no_trades_yet(&self.channel.at)),
        };
        let _ = reply.send(answer);
    }

    /// The source is new or back: what it sent in between has to be read.
    fn go_live(&mut self, live: Live) {
        self.down = None;
        self.from = self.tape.last_us().unwrap_or(self.from);
        self.until = TsUs::MAX;
        self.serve(live);
    }

    fn serve(&mut self, live: Live) {
        // How often the trades are asked for says nothing about the footprint.
        let live = Live { interval_ms: None, ..live };
        self.tell(|| Event::Live(live.clone()));
        self.live = Some(live);
    }

    fn add_live(&mut self, trades: &Trades) {
        self.precision = trades.ts_precision;
        let fresh: Vec<&Trade> = trades.trades.iter().filter(|trade| trade.ts_us > self.from).collect();
        if self.until == TsUs::MAX {
            self.until = fresh.iter().map(|trade| trade.ts_us).min().unwrap_or(TsUs::MAX);
        }
        self.add(&fresh, false);
    }

    /// The latest trades from whoever serves the topic, or from anybody while nobody does.
    fn read_recent(&self, registry: &Arc<Registry>) -> BoxFuture<'static, Recent> {
        let registry = Arc::clone(registry);
        let Channel { at, provider, .. } = self.channel.clone();
        let pinned = self.live.as_ref().map(|live| live.provider.clone()).or(provider);
        let read = async move {
            let pinned = pinned.as_deref();
            let data = DataType::Trades;
            let pick = Pick { exchange: &at.exchange, market: at.market, data: Some(data), pinned, live: false };
            let (trades, id) = registry.call(pick, |provider| provider.trades(&at, None, Some(RECENT_TRADES))).await?;
            let transport = registry.stream_mode(id, data).unwrap_or(StreamMode::Pull);
            Ok((trades, Live { provider: id.to_owned(), transport, interval_ms: None }))
        };
        read.boxed()
    }

    fn add_recent(&mut self, recent: Recent) {
        // Without the recent trades the footprint starts with the first live one.
        if let Ok((trades, live)) = recent {
            if self.live.is_none() {
                self.serve(live);
            }
            let missed = trades.trades.iter().filter(|trade| self.from < trade.ts_us && trade.ts_us < self.until);
            let missed: Vec<&Trade> = missed.collect();
            self.precision = trades.ts_precision;
            self.from = missed.iter().map(|trade| trade.ts_us).fold(self.from, TsUs::max);
            self.add(&missed, true);
        }
        if self.live.is_some() {
            self.settled = true;
            for reader in std::mem::take(&mut self.readers) {
                self.answer(reader);
            }
        }
    }

    fn add(&mut self, trades: &[&Trade], replace: bool) {
        let (added, regridded) = self.tape.add(trades);
        if added.is_empty() || self.followers.is_empty() {
            return;
        }
        for follower in &mut self.followers {
            follower.replace |= replace || regridded;
            if !follower.replace {
                self.tape.mark(follower.timeframe, &mut follower.marks, &added);
            }
        }
        let at = Instant::now() + if replace { Duration::ZERO } else { FLUSH };
        self.flush_at = Some(self.flush_at.map_or(at, |planned| planned.min(at)));
    }

    fn flush(&mut self) {
        self.flush_at = None;
        let mut followers = std::mem::take(&mut self.followers);
        for Follower { timeframe, out, marks, replace } in &mut followers {
            let marks = std::mem::take(marks);
            let snapshot = std::mem::take(replace);
            let bars = if snapshot {
                self.tape.bars(*timeframe, FOOTPRINT_MAX_BARS)
            } else if marks.is_empty() {
                continue;
            } else {
                self.tape.changes(*timeframe, &marks)
            };
            let _ = out.send(Event::Footprint { data: self.footprint(*timeframe, bars), snapshot });
        }
        self.followers = followers;
    }

    fn footprint(&self, timeframe: Timeframe, bars: Vec<FootprintBar>) -> Footprint {
        Footprint {
            instrument: self.channel.at.clone(),
            timeframe,
            ts_precision: self.precision,
            price_step: self.tape.price_step(timeframe),
            since_us: self.tape.since_us(timeframe),
            bars,
        }
    }

    fn tell(&self, event: impl Fn() -> Event) {
        for follower in &self.followers {
            let _ = follower.out.send(event());
        }
    }

    fn fail(self, error: &ApiError) {
        self.tell(|| Event::Failed(error.clone()));
        for reader in self.readers {
            let _ = reader.reply.send(Err(error.clone()));
        }
    }
}
