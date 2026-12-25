/**
 * The same load on any server that speaks the contract, to compare what it costs:
 * people with live topics open and requests at a steady rate. Prints the memory
 * and the CPU time of the server process, the messages and the answer times.
 *
 *   bun run load                                    the Bun server, demo market
 *   CONTRACT_SERVER_CMD=<command> bun run load      another server
 *   bun run load --real okx,kraken                  real exchanges, public data only
 */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { StreamChannel, StreamServerMessage } from '@profitmaker/types/contract';
import { openTarget, type Target } from './server';

const { values: flags } = parseArgs({
  options: {
    clients: { type: 'string', default: '200' },
    seconds: { type: 'string', default: '30' },
    requests: { type: 'string', default: '50' },
    real: { type: 'string' },
  },
});
const CLIENTS = Number(flags.clients);
const SECONDS = Number(flags.seconds);
const REQUESTS_PER_SECOND = Number(flags.requests);
const REAL = flags.real?.split(',');
/** The topics are open and the first answers are in before the measurement begins. */
const WARM_UP_MS = REAL ? 30_000 : 5_000;
const IDLE_MS = 5_000;

type Place = Pick<StreamChannel, 'exchange' | 'market' | 'symbol'>;

const COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'BNB', 'LTC'];

/** Spot only: ccxt keeps the futures of Kraken under an id of their own. */
const SPOT_ONLY = ['kraken'];

function places(): Place[] {
  if (!REAL) return COINS.map((coin) => ({ exchange: 'binance', market: 'spot', symbol: `${coin}/USDT` }));
  return REAL.flatMap((exchange) =>
    ['BTC', 'ETH'].flatMap((coin): Place[] => [
      { exchange, market: 'spot', symbol: `${coin}/USDT` },
      ...(SPOT_ONLY.includes(exchange) ? [] : [{ exchange, market: 'futures' as const, symbol: `${coin}/USDT:USDT` }]),
    ]),
  );
}

/** Resident memory in MB and CPU time in seconds that a process has used. */
async function usage(pid: number): Promise<{ mb: number; cpu: number }> {
  if (process.platform === 'linux') {
    const pages = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]);
    // The name in brackets may hold spaces; user and system time are 12 and 13 after it, in 1/100 s.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ');
    return { mb: pages / 1024, cpu: (Number(stat[11]) + Number(stat[12])) / 100 };
  }
  const out = await new Response(Bun.spawn(['ps', '-o', 'rss=,time=', '-p', String(pid)]).stdout).text();
  const [rss, time] = out.trim().split(/\s+/) as [string, string];
  return { mb: Number(rss) / 1024, cpu: time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) };
}

interface Counters {
  messages: number;
  bytes: number;
  topics: Set<string>;
  refused: Map<string, number>;
  closed: number;
}

/** One person: ticker, order book, trades and candles of one instrument. */
function connect(target: Target, at: Place, seen: Counters): Promise<WebSocket> {
  const socket = new WebSocket(`${target.url.replace('http', 'ws')}/api/v2/stream`);
  const channels: StreamChannel[] = [
    { ...at, type: 'ticker' },
    { ...at, type: 'orderbook' },
    { ...at, type: 'trades' },
    { ...at, type: 'candles', timeframe: '1m' },
  ];
  socket.onmessage = ({ data }) => {
    seen.messages++;
    seen.bytes += String(data).length;
    const message = JSON.parse(String(data)) as StreamServerMessage;
    if (message.op === 'subscribed') seen.topics.add(message.topic);
    if (message.op === 'error') {
      const code = `${at.exchange} ${at.market} ${message.error.code}`;
      seen.refused.set(code, (seen.refused.get(code) ?? 0) + 1);
    }
  };
  socket.onclose = () => void seen.closed++;
  return new Promise((done, failed) => {
    socket.onerror = () => failed(new Error('the server refused a connection'));
    socket.onopen = () => {
      channels.forEach((channel, i) => socket.send(JSON.stringify({ op: 'subscribe', id: String(i), channel })));
      done(socket);
    };
  });
}

const READS = ['ticker?', 'orderbook?limit=50&', 'trades?limit=100&', 'candles?timeframe=1m&limit=500&', 'info?'];

/** Reads of the market at a steady rate, whether or not the earlier ones are answered. */
function startRequests(target: Target, all: Place[]) {
  const times: number[] = [];
  const failed = new Map<string, number>();
  let sent = 0;
  const send = async () => {
    const n = sent++;
    const at = all[Math.floor(n / READS.length) % all.length]!;
    const query = `${READS[n % READS.length]}${new URLSearchParams({ ...at })}`;
    const start = performance.now();
    const status = await fetch(`${target.url}/api/v2/market/${query}`, { headers: { authorization: `Bearer ${target.apiToken}` } }).then(
      async (res) => (await res.arrayBuffer(), res.status),
      () => 0,
    );
    if (status === 200) times.push(performance.now() - start);
    else failed.set(`${at.exchange} ${status}`, (failed.get(`${at.exchange} ${status}`) ?? 0) + 1);
  };
  const timer = setInterval(() => void send(), 1000 / REQUESTS_PER_SECOND);
  return { times, failed, stop: () => clearInterval(timer) };
}

const share = (sorted: number[], part: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];
const round = (value: number | undefined) => (value === undefined ? null : Math.round(value * 10) / 10);

const target = await openTarget('selfhost', { real: REAL !== undefined, env: { NODE_ENV: 'production' } });
try {
  const pid = target.pid;
  if (pid === null) throw new Error('the load run starts the server itself: unset CONTRACT_URL');
  await Bun.sleep(IDLE_MS);
  const idle = await usage(pid);

  const all = places();
  const seen: Counters = { messages: 0, bytes: 0, topics: new Set(), refused: new Map(), closed: 0 };
  const sockets = await Promise.all(Array.from({ length: CLIENTS }, (_, i) => connect(target, all[i % all.length]!, seen)));
  const requests = startRequests(target, all);
  await Bun.sleep(WARM_UP_MS);

  const start = { at: performance.now(), messages: seen.messages, bytes: seen.bytes, ...(await usage(pid)) };
  requests.times.length = 0;
  const memory: number[] = [];
  for (let second = 0; second < SECONDS; second++) {
    await Bun.sleep(1000);
    memory.push((await usage(pid)).mb);
  }
  const end = await usage(pid);
  const seconds = (performance.now() - start.at) / 1000;
  requests.stop();
  const times = [...requests.times].sort((a, b) => a - b);

  console.log(
    JSON.stringify(
      {
        server: Bun.env.CONTRACT_SERVER_CMD ?? 'bun',
        market: REAL ?? 'demo',
        clients: CLIENTS,
        topics: seen.topics.size,
        idle_mb: round(idle.mb),
        start_cpu_s: round(idle.cpu),
        load_mb: round(memory.reduce((sum, mb) => sum + mb, 0) / memory.length),
        load_mb_max: round(Math.max(...memory)),
        cpu_percent_of_a_core: round(((end.cpu - start.cpu) / seconds) * 100),
        messages_per_s: Math.round((seen.messages - start.messages) / seconds),
        kb_per_s: Math.round((seen.bytes - start.bytes) / seconds / 1024),
        requests_per_s: round(times.length / seconds),
        answer_ms: { p50: round(share(times, 0.5)), p99: round(share(times, 0.99)) },
        failed_requests: Object.fromEntries(requests.failed),
        refused_topics: Object.fromEntries(seen.refused),
        lost_connections: seen.closed,
      },
      null,
      2,
    ),
  );
  for (const socket of sockets) socket.close();
} finally {
  await target.stop();
}
process.exit(0);
