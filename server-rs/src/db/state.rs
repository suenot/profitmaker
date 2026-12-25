//! Dashboards, widgets, groups and settings. Every query names the person: nobody reaches the
//! rows of another one.

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, Value as Cell, ValueRef};
use rusqlite::{Connection, OptionalExtension, Result, Row, params, params_from_iter};
use serde::de::DeserializeOwned;
use serde_json::value::RawValue;
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::contract::{Dashboard, Domain, Group, TsUs, Widget, WidgetPosition};
use crate::time::{MS, now_us};

/// A table whose rows belong to a person.
pub trait Table: Sized {
    const NAME: &'static str;
    const DOMAIN: Domain;
    /// The columns that `read` takes, in its order.
    const COLUMNS: &'static str;
    /// The condition for the rows of the person `?1`.
    const OWNED: &'static str = "user_id = ?1";

    fn read(row: &Row<'_>) -> Result<Self>;

    fn id(&self) -> &str;
}

impl Table for Dashboard {
    const NAME: &'static str = "dashboards";
    const DOMAIN: Domain = Domain::Dashboard;
    const COLUMNS: &'static str = "id, title, description, is_default, layout, created_at, updated_at";

    fn read(row: &Row<'_>) -> Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            is_default: row.get(3)?,
            layout: json(row, 4)?,
            created_ts_us: micros(row, 5)?,
            updated_ts_us: micros(row, 6)?,
        })
    }

    fn id(&self) -> &str {
        &self.id
    }
}

impl Table for Widget {
    const NAME: &'static str = "widgets";
    const DOMAIN: Domain = Domain::Widget;
    const COLUMNS: &'static str = "id, dashboard_id, type, default_title, user_title, position, pre_collapse_position, \
        config, group_id, show_group_selector, is_visible, is_minimized, created_at, updated_at";
    const OWNED: &'static str = "dashboard_id IN (SELECT id FROM dashboards WHERE user_id = ?1)";

    fn read(row: &Row<'_>) -> Result<Self> {
        let expanded: Option<Json<Value>> = row.get(6)?;
        Ok(Self {
            id: row.get(0)?,
            dashboard_id: row.get(1)?,
            kind: row.get(2)?,
            default_title: row.get(3)?,
            user_title: row.get(4)?,
            position: WidgetPosition::read(&json(row, 5)?),
            pre_collapse_position: expanded.filter(|Json(at)| !at.is_null()).map(|Json(at)| WidgetPosition::read(&at)),
            config: json(row, 7)?,
            group_id: row.get(8)?,
            show_group_selector: row.get(9)?,
            is_visible: row.get(10)?,
            is_minimized: row.get(11)?,
            created_ts_us: micros(row, 12)?,
            updated_ts_us: micros(row, 13)?,
        })
    }

    fn id(&self) -> &str {
        &self.id
    }
}

impl Table for Group {
    const NAME: &'static str = "groups";
    const DOMAIN: Domain = Domain::Group;
    const COLUMNS: &'static str =
        "id, name, color, trading_pair, account, exchange, market, description, created_at, updated_at";

    fn read(row: &Row<'_>) -> Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            trading_pair: row.get(3)?,
            account: row.get(4)?,
            exchange: row.get(5)?,
            market: row.get(6)?,
            description: row.get(7)?,
            created_ts_us: micros(row, 8)?,
            updated_ts_us: micros(row, 9)?,
        })
    }

    fn id(&self) -> &str {
        &self.id
    }
}

/// A column that holds JSON as text.
pub(super) struct Json<T>(pub T);

impl<T: DeserializeOwned> FromSql for Json<T> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        serde_json::from_str(value.as_str()?).map(Json).map_err(|error| FromSqlError::Other(Box::new(error)))
    }
}

fn json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> Result<T> {
    row.get(column).map(|Json(value)| value)
}

/// The tables keep times in milliseconds.
fn micros(row: &Row<'_>, column: usize) -> Result<TsUs> {
    Ok(row.get::<_, i64>(column)? * MS)
}

pub(super) fn now_ms() -> i64 {
    now_us() / MS
}

/// Columns to write. Their names are constants of the code, their values are bound.
#[derive(Default)]
pub struct Fields(Vec<(&'static str, Cell)>);

impl Fields {
    /// The `columns` that the input has a field for; the contract calls both the same.
    pub fn of(input: &Map<String, Value>, columns: &[&'static str]) -> Self {
        Self(columns.iter().filter_map(|column| Some((*column, cell(input.get(*column)?)))).collect())
    }

    /// Adds a column, or changes it.
    pub fn with(mut self, column: &'static str, value: impl Into<Cell>) -> Self {
        self.0.retain(|(name, _)| *name != column);
        self.0.push((column, value.into()));
        self
    }

    /// Writes a column only when the input left it out.
    pub fn or(self, column: &'static str, value: impl Into<Cell>) -> Self {
        if self.0.iter().any(|(name, _)| *name == column) { self } else { self.with(column, value) }
    }
}

/// A frame has a stored form of its own; other objects are kept as they came.
fn cell(value: &Value) -> Cell {
    match value {
        Value::Null => Cell::Null,
        Value::Bool(flag) => Cell::Integer((*flag).into()),
        Value::String(text) => Cell::Text(text.clone()),
        other => Cell::Text(other.to_string()),
    }
}

pub fn frame(position: &WidgetPosition) -> Cell {
    Cell::Text(position.stored().to_string())
}

pub fn list<T: Table>(db: &Connection, user: &str) -> Result<Vec<T>> {
    let sql = format!("SELECT {} FROM {} WHERE {} ORDER BY created_at, rowid", T::COLUMNS, T::NAME, T::OWNED);
    db.prepare_cached(&sql)?.query_map([user], T::read)?.collect()
}

pub fn get<T: Table>(db: &Connection, user: &str, id: &str) -> Result<Option<T>> {
    let sql = format!("SELECT {} FROM {} WHERE {} AND id = ?2", T::COLUMNS, T::NAME, T::OWNED);
    db.prepare_cached(&sql)?.query_row([user, id], T::read).optional()
}

/// The caller names the owner in `fields`.
pub fn insert<T: Table>(db: &Connection, fields: Fields) -> Result<T> {
    let now = now_ms();
    let fields = fields.with("id", Uuid::new_v4().to_string()).with("created_at", now).with("updated_at", now);
    let (names, values): (Vec<_>, Vec<_>) = fields.0.into_iter().unzip();
    let places = vec!["?"; names.len()].join(", ");
    let sql = format!("INSERT INTO {} ({}) VALUES ({places}) RETURNING {}", T::NAME, names.join(", "), T::COLUMNS);
    db.prepare_cached(&sql)?.query_row(params_from_iter(values), T::read)
}

/// `None`: the person has no such row.
pub fn update<T: Table>(db: &Connection, user: &str, id: &str, fields: Fields) -> Result<Option<T>> {
    let (names, values): (Vec<_>, Vec<_>) = fields.with("updated_at", now_ms()).0.into_iter().unzip();
    // ?1 is the person and ?2 the row.
    let set: Vec<String> = names.iter().zip(3..).map(|(name, place)| format!("{name} = ?{place}")).collect();
    let sql =
        format!("UPDATE {} SET {} WHERE {} AND id = ?2 RETURNING {}", T::NAME, set.join(", "), T::OWNED, T::COLUMNS);
    let known = [user, id].map(|text| Cell::Text(text.to_owned()));
    db.prepare_cached(&sql)?.query_row(params_from_iter(known.into_iter().chain(values)), T::read).optional()
}

/// The row as it was; `None`: the person has no such row.
pub fn delete<T: Table>(db: &Connection, user: &str, id: &str) -> Result<Option<T>> {
    let sql = format!("DELETE FROM {} WHERE {} AND id = ?2 RETURNING {}", T::NAME, T::OWNED, T::COLUMNS);
    db.prepare_cached(&sql)?.query_row([user, id], T::read).optional()
}

pub fn widgets_on(db: &Connection, dashboard: &str) -> Result<Vec<Widget>> {
    let sql = format!("SELECT {} FROM widgets WHERE dashboard_id = ?1 ORDER BY created_at, rowid", Widget::COLUMNS);
    db.prepare_cached(&sql)?.query_map([dashboard], Widget::read)?.collect()
}

/// Somebody has this widget.
pub fn widget_exists(db: &Connection, id: &str) -> Result<bool> {
    db.prepare_cached("SELECT 1 FROM widgets WHERE id = ?1")?.exists([id])
}

/// Takes the widgets out of a group; answers with those that were in it.
pub fn leave_group(db: &Connection, user: &str, group: &str) -> Result<Vec<Widget>> {
    let sql = format!(
        "UPDATE widgets SET group_id = NULL, updated_at = ?3 WHERE {} AND group_id = ?2 RETURNING {}",
        Widget::OWNED,
        Widget::COLUMNS
    );
    db.prepare_cached(&sql)?.query_map(params![user, group, now_ms()], Widget::read)?.collect()
}

pub fn settings(db: &Connection, user: &str) -> Result<Vec<(String, Box<RawValue>)>> {
    db.prepare_cached("SELECT key, value FROM user_settings WHERE user_id = ?1 ORDER BY key")?
        .query_map([user], |row| Ok((row.get(0)?, json(row, 1)?)))?
        .collect()
}

pub fn setting(db: &Connection, user: &str, key: &str) -> Result<Option<Box<RawValue>>> {
    db.prepare_cached("SELECT value FROM user_settings WHERE user_id = ?1 AND key = ?2")?
        .query_row([user, key], |row| json(row, 0))
        .optional()
}

/// `true`: the person had no such setting before.
pub fn put_setting(db: &Connection, user: &str, key: &str, value: &Value) -> Result<bool> {
    let known =
        db.prepare_cached("SELECT 1 FROM user_settings WHERE user_id = ?1 AND key = ?2")?.exists([user, key])?;
    db.prepare_cached(
        "INSERT INTO user_settings (id, user_id, key, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )?
    .execute(params![Uuid::new_v4().to_string(), user, key, value.to_string(), now_ms()])?;
    Ok(!known)
}

pub fn delete_setting(db: &Connection, user: &str, key: &str) -> Result<()> {
    db.prepare_cached("DELETE FROM user_settings WHERE user_id = ?1 AND key = ?2")?.execute([user, key])?;
    Ok(())
}
