//! Dashboards, widgets, groups and settings of the caller.

use std::collections::BTreeMap;
use std::sync::Arc;

use rusqlite::{Connection, TransactionBehavior};
use serde::Serialize;
use serde_json::value::{RawValue, to_raw_value};
use serde_json::{Map, Value, json};

use super::{Access, Answered, answer, not_served};
use crate::app::{App, Caller};
use crate::contract::{
    Action, ApiError, Dashboard, DashboardWithWidgets, Domain, ErrorCode, Group, Pixels, Widget, WidgetPosition,
    WidgetTypes,
};
use crate::db::state::{self, Fields, Table, frame};
use crate::stream::Change;

/// How far a copy lies from its original, so that both are seen.
const COPY_OFFSET: f64 = 24.0;

/// Settings that have a value before anybody sets them.
const EMPTY_LISTS: [&str; 2] = ["builtinWidgets.disabled", "modules.disabled"];

const DASHBOARD: &[&str] = &["title", "description", "is_default", "layout"];
const WIDGET: &[&str] = &["user_title", "config", "group_id", "show_group_selector", "is_visible", "is_minimized"];
const GROUP: &[&str] = &["name", "color", "description", "trading_pair", "exchange", "market", "account"];
const CONTEXT: &[&str] = &["trading_pair", "exchange", "market", "account"];

pub async fn run(
    app: &App,
    caller: &Caller,
    client: Option<&str>,
    name: &str,
    input: Value,
) -> Result<Answered, ApiError> {
    if name == "widgets.listTypes" {
        // Modules are not served yet, so nobody adds a type.
        return answer(&WidgetTypes { builtin: &app.catalog.widget_types, modules: &[] }, None);
    }
    let Value::Object(input) = input else { return Err(ApiError::new(ErrorCode::BadRequest)) };
    // A write that starts as a read could find that another process wrote in between.
    let reads = app.catalog.get(name).is_some_and(|spec| spec.access == Access::Read);
    let behavior = if reads { TransactionBehavior::Deferred } else { TransactionBehavior::Immediate };
    let (name, input) = (name.to_owned(), Input(input));
    let (user, client) = (caller.user_id().to_owned(), client.map(str::to_owned));
    let pages = Arc::clone(&app.pages);
    let work = move |connection: &mut Connection| {
        let transaction = connection.transaction_with_behavior(behavior)?;
        let mut desk = Desk { db: &transaction, user: &user, changes: Vec::new() };
        let done = desk.run(&name, &input);
        let changes = desk.changes;
        match done {
            Ok(answered) => {
                transaction.commit()?;
                // Still under the lock of the database: pages hear of changes in the order they were made.
                pages.publish(&user, client.as_deref(), &changes);
                Ok(Ok(answered))
            }
            Err(Failure::Refused(error)) => Ok(Err(error)),
            Err(Failure::Database(error)) => Err(error),
        }
    };
    app.db.run(work).await?
}

/// Nothing of a failed command stays in the database.
enum Failure {
    Refused(ApiError),
    Database(rusqlite::Error),
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self::Refused(error)
    }
}

impl From<rusqlite::Error> for Failure {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

type Done<T> = Result<T, Failure>;

fn missing(what: &str) -> Failure {
    ApiError::with(ErrorCode::NotFound, format!("{what} not found")).into()
}

fn forbidden(reason: &'static str) -> Failure {
    ApiError::with(ErrorCode::Forbidden, reason).into()
}

/// An input that passed the check of the catalog.
struct Input(Map<String, Value>);

impl Input {
    fn text(&self, name: &str) -> &str {
        self.0.get(name).and_then(Value::as_str).unwrap_or_default()
    }

    /// Ids are stored in lower case.
    fn id(&self, name: &str) -> String {
        self.text(name).to_ascii_lowercase()
    }

    fn number(&self, name: &str) -> f64 {
        self.0.get(name).and_then(Value::as_f64).unwrap_or_default()
    }

    fn fields(&self, columns: &[&'static str]) -> Fields {
        Fields::of(&self.0, columns)
    }

    fn confirmed(&self, name: &str) -> Done<()> {
        if self.0.get("confirm") == Some(&Value::Bool(true)) {
            return Ok(());
        }
        let reason = format!("{name} needs confirm: true after the user agreed");
        Err(ApiError::with(ErrorCode::BadRequest, reason).into())
    }
}

/// An answer with one field.
fn named<T: Serialize>(name: &str, value: T) -> Done<Answered> {
    done(&BTreeMap::from([(name, value)]))
}

fn done<T: Serialize>(value: &T) -> Done<Answered> {
    Ok(answer(value, None)?)
}

/// What a person works on, in one transaction.
struct Desk<'a> {
    db: &'a Connection,
    user: &'a str,
    /// What the pages hear when the transaction is done.
    changes: Vec<Change>,
}

impl Desk<'_> {
    fn run(&mut self, name: &str, input: &Input) -> Done<Answered> {
        match name {
            "dashboards.list" => named("dashboards", self.list::<Dashboard>()?),
            "dashboards.get" => {
                let id = input.id("dashboard_id");
                let dashboard = state::get(self.db, self.user, &id)?.ok_or_else(|| missing("Dashboard"))?;
                done(&DashboardWithWidgets { dashboard, widgets: state::widgets_on(self.db, &id)? })
            }
            "dashboards.create" => {
                let fields = input.fields(DASHBOARD).or("is_default", false).or("layout", "{}".to_owned());
                self.insert::<Dashboard>(fields.with("user_id", self.user.to_owned()))
            }
            "dashboards.update" => {
                self.update::<Dashboard>(&input.id("dashboard_id"), input.fields(DASHBOARD), "Dashboard")
            }
            "dashboards.delete" => {
                input.confirmed(name)?;
                self.delete::<Dashboard>(&input.id("dashboard_id"), "Dashboard")
            }

            "widgets.list" => {
                let id = input.id("dashboard_id");
                self.own_dashboard(&id)?;
                named("widgets", state::widgets_on(self.db, &id)?)
            }
            "widgets.add" => self.add_widget(input),
            "widgets.update" => self.update_widget(input),
            "widgets.move" | "widgets.resize" => {
                let id = input.id("widget_id");
                let mut position = self.widget(&id)?.position;
                if name == "widgets.move" {
                    (position.x, position.y) = (Pixels(input.number("x")), Pixels(input.number("y")));
                } else {
                    position.width = Pixels(input.number("width"));
                    position.height = Pixels(input.number("height"));
                }
                self.update::<Widget>(&id, Fields::default().with("position", frame(&position)), "Widget")
            }
            "widgets.setFrames" => self.set_frames(input),
            "widgets.rename" => {
                let title = input.0.get("title").and_then(Value::as_str).map(str::to_owned);
                self.change_widget(&input.id("widget_id"), Fields::default().with("user_title", title))
            }
            "widgets.duplicate" => self.duplicate(&input.id("widget_id")),
            "widgets.remove" => {
                let id = input.id("widget_id");
                self.widget(&id)?;
                self.delete::<Widget>(&id, "Widget")
            }

            "groups.list" => named("groups", self.list::<Group>()?),
            "groups.create" => {
                let fields = input.fields(GROUP).or("color", "transparent".to_owned());
                self.insert::<Group>(fields.with("user_id", self.user.to_owned()))
            }
            "groups.update" => self.update::<Group>(&input.id("group_id"), input.fields(GROUP), "Group"),
            "groups.setContext" => self.update::<Group>(&input.id("group_id"), input.fields(CONTEXT), "Group"),
            "groups.assignWidget" => self.change_widget(&input.id("widget_id"), input.fields(&["group_id"])),
            "groups.delete" => {
                let id = input.id("group_id");
                for widget in state::leave_group(self.db, self.user, &id)? {
                    self.changed(Domain::Widget, Action::Updated, &widget.id, &widget)?;
                }
                self.delete::<Group>(&id, "Group")
            }

            "settings.list" => {
                named("settings", state::settings(self.db, self.user)?.into_iter().collect::<BTreeMap<_, _>>())
            }
            "settings.get" => {
                let key = input.text("key");
                let value = match state::setting(self.db, self.user, key)? {
                    Some(value) => value,
                    None => raw(&if EMPTY_LISTS.contains(&key) { json!([]) } else { Value::Null })?,
                };
                done(&Setting { key, value: &value })
            }
            "settings.set" => {
                let key = input.text("key");
                let Some(value) = input.0.get("value").filter(|value| !value.is_null()) else {
                    let reason = "value: a JSON value other than null is required; settings.delete removes a setting";
                    return Err(ApiError::with(ErrorCode::BadRequest, reason).into());
                };
                let is_new = state::put_setting(self.db, self.user, key, value)?;
                let setting = Setting { key, value: &raw(value)? };
                self.changed(Domain::Settings, if is_new { Action::Created } else { Action::Updated }, key, &setting)?;
                done(&setting)
            }
            "settings.delete" => {
                let key = input.text("key");
                state::delete_setting(self.db, self.user, key)?;
                self.changed(Domain::Settings, Action::Deleted, key, &json!({ "key": key }))?;
                named("deleted", key)
            }
            _ => Err(not_served(name).into()),
        }
    }

    fn changed<T: Serialize>(&mut self, domain: Domain, action: Action, id: &str, data: &T) -> Done<()> {
        self.changes.push(Change { domain, action, id: id.to_owned(), data: raw(data)? });
        Ok(())
    }

    fn list<T: Table>(&self) -> Done<Vec<T>> {
        Ok(state::list(self.db, self.user)?)
    }

    fn insert<T: Table + Serialize>(&mut self, fields: Fields) -> Done<Answered> {
        let row: T = state::insert(self.db, fields)?;
        self.changed(T::DOMAIN, Action::Created, row.id(), &row)?;
        done(&row)
    }

    fn update<T: Table + Serialize>(&mut self, id: &str, fields: Fields, what: &str) -> Done<Answered> {
        let row: T = state::update(self.db, self.user, id, fields)?.ok_or_else(|| missing(what))?;
        self.changed(T::DOMAIN, Action::Updated, id, &row)?;
        done(&row)
    }

    fn delete<T: Table + Serialize>(&mut self, id: &str, what: &str) -> Done<Answered> {
        let row: T = state::delete(self.db, self.user, id)?.ok_or_else(|| missing(what))?;
        self.changed(T::DOMAIN, Action::Deleted, id, &row)?;
        named("deleted", id)
    }

    fn own_dashboard(&self, id: &str) -> Done<Dashboard> {
        state::get(self.db, self.user, id)?.ok_or_else(|| forbidden("Not your dashboard"))
    }

    fn widget(&self, id: &str) -> Done<Widget> {
        match state::get(self.db, self.user, id)? {
            Some(widget) => Ok(widget),
            None if state::widget_exists(self.db, id)? => Err(forbidden("Not your widget")),
            None => Err(missing("Widget")),
        }
    }

    fn change_widget(&mut self, id: &str, fields: Fields) -> Done<Answered> {
        self.widget(id)?;
        self.update::<Widget>(id, fields, "Widget")
    }

    fn add_widget(&mut self, input: &Input) -> Done<Answered> {
        let dashboard = self.own_dashboard(&input.id("dashboard_id"))?;
        let kind = input.text("type");
        let title = Some(input.text("default_title")).filter(|title| !title.is_empty()).unwrap_or(kind);
        let fields = input
            .fields(&["type", "user_title", "config", "group_id", "show_group_selector", "is_visible"])
            .or("config", "{}".to_owned())
            .with("default_title", title.to_owned())
            .with("position", frame(&WidgetPosition::read(&input.0["position"])))
            .with("dashboard_id", dashboard.id);
        self.insert::<Widget>(fields)
    }

    fn update_widget(&mut self, input: &Input) -> Done<Answered> {
        let mut fields = input.fields(WIDGET);
        for column in ["position", "pre_collapse_position"] {
            if let Some(position) = input.0.get(column) {
                let position = (!position.is_null()).then(|| frame(&WidgetPosition::read(position)));
                fields = fields.with(column, position);
            }
        }
        self.change_widget(&input.id("widget_id"), fields)
    }

    /// Frames of widgets that the caller does not have are left out.
    fn set_frames(&mut self, input: &Input) -> Done<Answered> {
        let mut frames: Vec<(String, WidgetPosition)> = Vec::new();
        for item in input.0.get("frames").and_then(Value::as_array).into_iter().flatten() {
            let id = item["widget_id"].as_str().unwrap_or_default().to_ascii_lowercase();
            // The last frame of a widget counts.
            frames.retain(|(known, _)| *known != id);
            frames.push((id, WidgetPosition::read(&item["position"])));
        }
        let mut widgets = Vec::new();
        for (id, position) in frames {
            let fields = Fields::default().with("position", frame(&position));
            if let Some(widget) = state::update::<Widget>(self.db, self.user, &id, fields)? {
                self.changed(Domain::Widget, Action::Updated, &id, &widget)?;
                widgets.push(widget);
            }
        }
        named("widgets", widgets)
    }

    fn duplicate(&mut self, id: &str) -> Done<Answered> {
        let from = self.widget(id)?;
        let expanded = from.pre_collapse_position.filter(|_| from.is_minimized);
        let mut position = expanded.unwrap_or(from.position);
        position.x.0 += COPY_OFFSET;
        position.y.0 += COPY_OFFSET;
        let fields = Fields::default()
            .with("dashboard_id", from.dashboard_id)
            .with("type", from.kind)
            .with("default_title", from.default_title)
            .with("user_title", from.user_title)
            .with("position", frame(&position))
            .with("config", from.config.get().to_owned())
            .with("group_id", from.group_id)
            .with("show_group_selector", from.show_group_selector)
            .with("is_visible", true)
            .with("is_minimized", false);
        self.insert::<Widget>(fields)
    }
}

#[derive(Serialize)]
struct Setting<'a> {
    key: &'a str,
    value: &'a RawValue,
}

fn raw<T: Serialize>(value: &T) -> Done<Box<RawValue>> {
    to_raw_value(value).map_err(|error| {
        tracing::error!("cannot write a change: {error}");
        ApiError::new(ErrorCode::Internal).into()
    })
}
