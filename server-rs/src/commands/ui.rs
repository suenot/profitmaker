//! Commands that an open terminal page carries out.

use serde_json::{Value, json};

use super::{Answered, answer, not_served};
use crate::app::{App, Caller};
use crate::contract::ApiError;

pub async fn run(app: &App, caller: &Caller, name: &str, input: &Value) -> Result<Answered, ApiError> {
    let (kind, payload) = match name {
        "dashboards.setActive" => ("set_active_dashboard", json!({ "dashboardId": input["dashboard_id"] })),
        "ui.getState" => ("get_ui_state", json!({})),
        "ui.getFocus" => ("get_focus", json!({})),
        "ui.bringWidgetToFront" => {
            ("bring_widget_to_front", json!({ "dashboardId": input["dashboard_id"], "widgetId": input["widget_id"] }))
        }
        "ui.setWidgetSettings" => (
            "set_widget_settings",
            json!({
                "widgetId": input["widget_id"],
                "widgetType": input["widget_type"],
                "settings": input["settings"],
            }),
        ),
        "ui.collapseWidget" => ("collapse_widget", json!({ "widgetId": input["widget_id"] })),
        "ui.expandWidget" => ("expand_widget", json!({ "widgetId": input["widget_id"] })),
        _ => return Err(not_served(name)),
    };
    answer(&app.pages.ask(caller.user_id(), kind, &payload).await?, None)
}
