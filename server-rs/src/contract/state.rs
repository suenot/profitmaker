use serde::{Serialize, Serializer};
use serde_json::value::RawValue;
use serde_json::{Value, json};

use super::TsUs;

/// A length on the work area. A whole one is written without a fraction, as JavaScript does.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pixels(pub f64);

impl Serialize for Pixels {
    fn serialize<S: Serializer>(&self, out: S) -> Result<S::Ok, S::Error> {
        let whole = self.0 as i64;
        if whole as f64 == self.0 { out.serialize_i64(whole) } else { out.serialize_f64(self.0) }
    }
}

/// The frame of a widget in pixels of the work area.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct WidgetPosition {
    pub x: Pixels,
    pub y: Pixels,
    pub width: Pixels,
    pub height: Pixels,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub z_index: Option<i64>,
}

impl WidgetPosition {
    /// Reads the form of the contract and the stored one. A stored frame may miss a number.
    pub fn read(value: &Value) -> Self {
        let number = |name: &str| value.get(name).and_then(Value::as_f64).unwrap_or_default();
        let z_index = ["zIndex", "z_index"].iter().find_map(|name| value.get(name)?.as_f64());
        Self {
            x: Pixels(number("x")),
            y: Pixels(number("y")),
            width: Pixels(number("width").max(0.0)),
            height: Pixels(number("height").max(0.0)),
            z_index: z_index.filter(|z| z.fract() == 0.0).map(|z| z as i64),
        }
    }

    /// The form in the database: the one the pages have always written.
    pub fn stored(&self) -> Value {
        let mut stored = json!({ "x": self.x, "y": self.y, "width": self.width, "height": self.height });
        if let Some(z_index) = self.z_index {
            stored["zIndex"] = z_index.into();
        }
        stored
    }
}

#[derive(Debug, Serialize)]
pub struct Dashboard {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub is_default: bool,
    pub layout: Box<RawValue>,
    pub created_ts_us: TsUs,
    pub updated_ts_us: TsUs,
}

#[derive(Debug, Serialize)]
pub struct DashboardWithWidgets {
    #[serde(flatten)]
    pub dashboard: Dashboard,
    pub widgets: Vec<Widget>,
}

#[derive(Debug, Serialize)]
pub struct Widget {
    pub id: String,
    pub dashboard_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub default_title: String,
    pub user_title: Option<String>,
    pub position: WidgetPosition,
    /// The frame to go back to when the widget is expanded.
    pub pre_collapse_position: Option<WidgetPosition>,
    pub config: Box<RawValue>,
    pub group_id: Option<String>,
    pub show_group_selector: bool,
    pub is_visible: bool,
    pub is_minimized: bool,
    pub created_ts_us: TsUs,
    pub updated_ts_us: TsUs,
}

/// Widgets of one group show the same instrument.
#[derive(Debug, Serialize)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub color: String,
    pub trading_pair: Option<String>,
    pub account: Option<String>,
    pub exchange: Option<String>,
    pub market: Option<String>,
    pub description: Option<String>,
    pub created_ts_us: TsUs,
    pub updated_ts_us: TsUs,
}

#[derive(Debug, Serialize)]
pub struct WidgetTypes<'a> {
    pub builtin: &'a [String],
    pub modules: &'a [ModuleWidget],
}

#[derive(Debug, Serialize)]
pub struct ModuleWidget {
    #[serde(rename = "type")]
    pub kind: String,
    pub module_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Domain {
    Dashboard,
    Widget,
    Group,
    Settings,
    Provider,
    ConditionalOrder,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Created,
    Updated,
    Deleted,
}

/// What the other pages of a person learn about a change.
#[derive(Debug, Serialize)]
pub struct StateChanged<'a> {
    pub domain: Domain,
    pub action: Action,
    pub id: &'a str,
    /// The item after the change, or as it was before a delete.
    pub data: &'a RawValue,
    /// The client that made the change: it skips its own echo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<&'a str>,
    /// Grows with every change; a page drops events older than the last one it saw.
    pub rev: u64,
}

/// What a terminal page answered to a command.
#[derive(Debug, Serialize)]
pub struct UiDone {
    pub ok: bool,
    pub command_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_keeps_its_two_forms() {
        let frame = WidgetPosition::read(&json!({ "x": 10, "y": 0.5, "width": -4, "height": 200.0, "z_index": 3 }));
        assert_eq!(serde_json::to_string(&frame).unwrap(), r#"{"x":10,"y":0.5,"width":0,"height":200,"z_index":3}"#);
        assert_eq!(frame.stored()["zIndex"], 3);
        assert_eq!(WidgetPosition::read(&frame.stored()), frame);
        assert_eq!(WidgetPosition::read(&json!({ "zIndex": 1.5 })), WidgetPosition::default());
        assert_eq!(WidgetPosition::read(&Value::Null), WidgetPosition::default());
    }
}
