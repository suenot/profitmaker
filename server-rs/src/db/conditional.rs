//! Orders that wait on the server for a price.

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, OptionalExtension, Params, Result, Row, ToSql, params};
use serde::Serialize;
use serde::de::value::Error as BadWord;
use serde::de::{DeserializeOwned, IntoDeserializer};
use serde_json::Value;

use super::Done;
use super::state::{Json, now_ms};
use crate::contract::{ApiError, ConditionalOrder, ConditionalStatus, ErrorCode, Instrument, TsUs};
use crate::keys::Permit;
use crate::time::MS;

const MAX_ACTIVE: i64 = 50;
const MAX_LISTED: usize = 500;
const SPENT_AT_ONCE: usize = 200;

const COLUMNS: &str = "id, user_id, sso_user_id, account_id, exchange, market, symbol, side, amount, kind, \"when\", \
                       trigger_price, trail_percent, trail_amount, peak_price, order_type, limit_price, reduce_only, \
                       oco_group, status, order_id, message, created_at, updated_at, fired_at, grant_id, \
                       grant_until_us, steps, entry_price, leverage";

/// An order together with what only the server knows about it.
#[derive(Clone, Debug, PartialEq)]
pub struct Stored {
    /// The local id of the person.
    pub user: String,
    /// The same person by `Owner::key`.
    pub owner: String,
    /// Lets the server place the order while the person is signed out.
    pub permit: Option<Permit>,
    pub order: ConditionalOrder,
}

/// A value that the table keeps as the word the contract has for it.
struct Word<T>(T);

impl<T: Serialize> ToSql for Word<T> {
    fn to_sql(&self, to: Assign) -> Result<()> {
        match serde_json::to_value(&self.0) {
            Ok(Value::String(word)) => word.to_sql(to),
            Ok(other) => Err(rusqlite::Error::ToSqlConversionFailure(format!("not a word: {other}").into())),
            Err(error) => Err(rusqlite::Error::ToSqlConversionFailure(error.into())),
        }
    }
}

impl<T: DeserializeOwned> FromSql for Word<T> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let word = T::deserialize(value.as_str()?.into_deserializer());
        word.map(Word).map_err(|error: BadWord| FromSqlError::Other(error.into()))
    }
}

/// Saves a new order. A person has only so many that wait.
pub fn create(db: &Connection, new: &Stored) -> Done<()> {
    let refused = |reason: &str| Err(ApiError::with(ErrorCode::Conflict, reason).into());
    let order = &new.order;
    let active = "SELECT count(*) FROM conditional_orders WHERE user_id = ?1 AND status = 'active'";
    if db.query_row(active, [&new.user], |row| row.get::<_, i64>(0))? >= MAX_ACTIVE {
        return refused(&format!("at most {MAX_ACTIVE} active conditional orders; cancel some first"));
    }
    let too_late = "SELECT 1 FROM conditional_orders WHERE user_id = ?1 AND oco_group = ?2 AND status = 'placed'";
    if db.query_row(too_late, params![new.user, order.oco_group], |_| Ok(())).optional()?.is_some() {
        return refused("another order of its group was already placed");
    }
    let marks = vec!["?"; COLUMNS.split(',').count()].join(", ");
    let steps = order.steps.as_ref().map(|steps| serde_json::to_string(steps).unwrap_or_default());
    db.execute(
        &format!("INSERT INTO conditional_orders ({COLUMNS}) VALUES ({marks})"),
        params![
            order.id,
            new.user,
            new.owner,
            order.account_id,
            order.at.exchange,
            Word(order.at.market),
            order.at.symbol,
            Word(order.side),
            order.amount,
            Word(order.kind),
            Word(order.when),
            order.trigger_price,
            order.trail_percent,
            order.trail_amount,
            order.peak_price,
            Word(order.order_type),
            order.limit_price,
            order.reduce_only,
            order.oco_group,
            Word(order.status),
            order.order_id,
            order.message,
            order.created_ts_us / MS,
            order.updated_ts_us / MS,
            order.fired_ts_us.map(|at| at / MS),
            new.permit.as_ref().map(|permit| &permit.id),
            new.permit.as_ref().map(|permit| permit.until_us),
            steps,
            order.entry_price,
            order.leverage,
        ],
    )?;
    Ok(())
}

/// The orders of a person, the newest first.
pub fn list(db: &Connection, user: &str, all: bool) -> Result<Vec<Stored>> {
    let which = if all { "" } else { "AND status = 'active'" };
    let rest = format!("WHERE user_id = ?1 {which} ORDER BY created_at DESC, rowid DESC LIMIT {MAX_LISTED}");
    select(db, &rest, [user])
}

pub fn find(db: &Connection, user: &str, id: &str) -> Result<Option<Stored>> {
    Ok(select(db, "WHERE id = ?1 AND user_id = ?2", [id, user])?.pop())
}

/// The orders of everybody in this state.
pub fn in_state(db: &Connection, status: ConditionalStatus) -> Result<Vec<Stored>> {
    select(db, "WHERE status = ?1 ORDER BY created_at", [Word(status)])
}

/// Saves the level of an order that still waits.
pub fn save_level(db: &Connection, order: &ConditionalOrder) -> Result<Vec<Stored>> {
    let set = "peak_price = ?2, trail_percent = ?3, trigger_price = ?4, updated_at = ?5 WHERE id = ?1 AND status = \
               'active'";
    let level = params![order.id, order.peak_price, order.trail_percent, order.trigger_price, now_ms()];
    update(db, set, level)
}

/// Takes an order to place it. None: it does not wait any more, or another of its group is on its way.
pub fn claim(db: &Connection, id: &str) -> Result<Vec<Stored>> {
    let set = "status = 'triggered', fired_at = ?2, updated_at = ?2 WHERE id = ?1 AND status = 'active' AND NOT EXISTS \
               (SELECT 1 FROM conditional_orders AS other WHERE other.user_id = conditional_orders.user_id AND \
               other.oco_group = conditional_orders.oco_group AND other.status = 'triggered')";
    update(db, set, params![id, now_ms()])
}

/// The exchange took the order. After it come the others of its group, which are canceled now.
pub fn placed(db: &Connection, id: &str, order_id: &str) -> Result<Vec<Stored>> {
    let set = "status = 'placed', order_id = ?2, message = NULL, updated_at = ?3 WHERE id = ?1 AND status = \
               'triggered'";
    let mut changed = update(db, set, params![id, order_id, now_ms()])?;
    let Some(placed) = changed.first() else { return Ok(changed) };
    let set = "status = 'canceled', message = 'another order of its group fired', updated_at = ?4 \
               WHERE user_id = ?1 AND oco_group = ?2 AND id <> ?3 AND status = 'active'";
    let others = update(db, set, params![placed.user, placed.order.oco_group, id, now_ms()])?;
    changed.extend(others);
    Ok(changed)
}

pub fn failed(db: &Connection, id: &str, message: &str) -> Result<Vec<Stored>> {
    let set = "status = 'failed', message = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'triggered'";
    update(db, set, params![id, message, now_ms()])
}

pub fn cancel(db: &Connection, user: &str, id: &str) -> Result<Vec<Stored>> {
    let set = "status = 'canceled', updated_at = ?3 WHERE id = ?1 AND user_id = ?2 AND status = 'active'";
    update(db, set, params![id, user, now_ms()])
}

/// Orders that are over while their permission still lasts.
pub fn spent_permits(db: &Connection, now_us: TsUs) -> Result<Vec<Stored>> {
    let rest = format!(
        "WHERE grant_id IS NOT NULL AND grant_until_us > ?1 AND status NOT IN ('active', 'triggered') LIMIT \
         {SPENT_AT_ONCE}"
    );
    select(db, &rest, [now_us])
}

pub fn forget_permit(db: &Connection, id: &str) -> Result<()> {
    db.execute("UPDATE conditional_orders SET grant_id = NULL WHERE id = ?1", [id]).map(drop)
}

fn select(db: &Connection, rest: &str, values: impl Params) -> Result<Vec<Stored>> {
    let mut rows = db.prepare_cached(&format!("SELECT {COLUMNS} FROM conditional_orders {rest}"))?;
    rows.query_map(values, read)?.collect()
}

fn update(db: &Connection, set: &str, values: impl Params) -> Result<Vec<Stored>> {
    let mut rows = db.prepare_cached(&format!("UPDATE conditional_orders SET {set} RETURNING {COLUMNS}"))?;
    rows.query_map(values, read)?.collect()
}

fn read(row: &Row<'_>) -> Result<Stored> {
    fn word<T: DeserializeOwned>(row: &Row<'_>, column: &str) -> Result<T> {
        row.get(column).map(|Word(value)| value)
    }
    let micros = |column: &str| Ok::<_, rusqlite::Error>(row.get::<_, Option<i64>>(column)?.map(|ms| ms * MS));
    let permit = row.get::<_, Option<String>>("grant_id")?.zip(row.get("grant_until_us")?);
    Ok(Stored {
        user: row.get("user_id")?,
        owner: row.get("sso_user_id")?,
        permit: permit.map(|(id, until_us)| Permit { id, until_us }),
        order: ConditionalOrder {
            id: row.get("id")?,
            account_id: row.get("account_id")?,
            at: Instrument { exchange: row.get("exchange")?, market: word(row, "market")?, symbol: row.get("symbol")? },
            side: word(row, "side")?,
            amount: row.get("amount")?,
            kind: word(row, "kind")?,
            when: word(row, "when")?,
            trigger_price: row.get("trigger_price")?,
            trail_percent: row.get("trail_percent")?,
            trail_amount: row.get("trail_amount")?,
            peak_price: row.get("peak_price")?,
            order_type: word(row, "order_type")?,
            limit_price: row.get("limit_price")?,
            reduce_only: row.get("reduce_only")?,
            oco_group: row.get("oco_group")?,
            status: word(row, "status")?,
            order_id: row.get("order_id")?,
            message: row.get("message")?,
            created_ts_us: micros("created_at")?.unwrap_or_default(),
            updated_ts_us: micros("updated_at")?.unwrap_or_default(),
            fired_ts_us: micros("fired_at")?,
            sign_in_until_ts_us: None,
            without_sign_in_until_ts_us: None,
            steps: row.get::<_, Option<Json<_>>>("steps")?.map(|Json(steps)| steps),
            entry_price: row.get("entry_price")?,
            leverage: row.get("leverage")?,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conditional::testing::waiting;
    use crate::config::Database;
    use crate::contract::{ConditionalKind, DistanceStep, Side};
    use crate::db::{Db, users};

    async fn person(db: &Db) -> String {
        let made = db.run(|db| users::register(db, "ann@example.test", None, "hash", "token")).await.unwrap();
        made.expect("a new person").id
    }

    fn of(user: &str, group: Option<&str>) -> Stored {
        let mut stored = waiting(ConditionalKind::StopLoss, Side::Sell);
        stored.user = user.to_owned();
        stored.order.trigger_price = Some(90.0);
        stored.order.oco_group = group.map(str::to_owned);
        stored
    }

    #[tokio::test]
    async fn an_order_is_read_as_it_was_written() {
        let db = Db::open(&Database::Memory).unwrap();
        let mut stored = of(&person(&db).await, Some("g"));
        stored.permit = Some(Permit { id: "p".to_owned(), until_us: 1_234_567 });
        stored.order.steps = Some(vec![DistanceStep { after_us: 0, percent: 2.5 }]);
        stored.order.entry_price = Some(92.5);
        stored.order.leverage = Some(7);
        let (new, id, user) = (stored.clone(), stored.order.id.clone(), stored.user.clone());
        db.write(move |db| create(db, &new)).await.unwrap();
        let read = db.run(move |db| find(db, &user, &id)).await.unwrap().unwrap();
        assert_eq!(format!("{read:?}"), format!("{stored:?}"));
        let foreign = db.run(move |db| find(db, "bob", &stored.order.id)).await.unwrap();
        assert!(foreign.is_none());
    }

    #[tokio::test]
    async fn one_order_of_a_group_is_on_its_way_at_a_time() {
        let db = Db::open(&Database::Memory).unwrap();
        let user = person(&db).await;
        let group = [of(&user, Some("g")), of(&user, Some("g")), of(&user, None)];
        let [first, second, alone] = group.each_ref().map(|stored| stored.order.id.clone());
        let late = of(&user, Some("g"));
        db.run(move |db| {
            for stored in &group {
                assert!(create(db, stored).is_ok());
            }
            assert_eq!(claim(db, &first)?.len(), 1);
            assert_eq!(claim(db, &first)?.len(), 0);
            assert_eq!(claim(db, &second)?.len(), 0);
            assert_eq!(claim(db, &alone)?.len(), 1);
            assert_eq!(failed(db, &first, "refused")?.len(), 1);
            assert_eq!(claim(db, &second)?.len(), 1);
            assert_eq!(placed(db, &second, "7")?.len(), 1);
            assert!(matches!(create(db, &late), Err(crate::db::Failure::Refused(_))), "its group is over");
            Ok(())
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_person_has_so_many_waiting_orders() {
        let db = Db::open(&Database::Memory).unwrap();
        let user = person(&db).await;
        db.run(move |db| {
            let made = (0..=MAX_ACTIVE).map(|_| create(db, &of(&user, None)).is_ok()).filter(|made| *made).count();
            assert_eq!(made, 50);
            let first = list(db, &user, false)?.pop().unwrap();
            assert_eq!(cancel(db, "bob", &first.order.id)?.len(), 0);
            assert_eq!(cancel(db, &user, &first.order.id)?.len(), 1);
            assert!(create(db, &of(&user, None)).is_ok());
            assert_eq!((list(db, &user, false)?.len(), list(db, &user, true)?.len()), (50, 51));
            Ok(())
        })
        .await
        .unwrap();
    }
}
