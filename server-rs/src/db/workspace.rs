//! What a person finds after registration. The same as in packages/server, defaultDashboard.ts;
//! the contract tests compare the two.

use rusqlite::{Connection, Result};
use serde_json::json;

use super::state::{Fields, Table, frame, insert};
use crate::contract::{Dashboard, Group, Pixels, Widget, WidgetPosition};

/// Type, title, and the frame: x, y, width, height.
const WIDGETS: [(&str, &str, [f64; 4]); 6] = [
    ("chart", "Chart", [0.0, 0.0, 800.0, 500.0]),
    ("orderbook", "Order Book", [810.0, 0.0, 350.0, 500.0]),
    ("trades", "Trades", [1170.0, 0.0, 350.0, 500.0]),
    ("orderForm", "Order Form", [810.0, 510.0, 350.0, 400.0]),
    ("userBalances", "Balances", [0.0, 510.0, 800.0, 400.0]),
    ("userTradingData", "Trading Data", [1170.0, 510.0, 350.0, 400.0]),
];

pub fn create(db: &Connection, user: &str) -> Result<()> {
    let owned = || Fields::default().with("user_id", user.to_owned());
    let text = |text: &str| text.to_owned();
    let group: Group = insert(
        db,
        owned()
            .with("name", text("Default"))
            .with("color", text("transparent"))
            .with("exchange", text("binance"))
            .with("market", text("spot"))
            .with("trading_pair", text("BTC/USDT")),
    )?;
    let layout = json!({ "gridSize": { "width": 1920, "height": 1080 }, "snapToGrid": true, "gridStep": 10 });
    let dashboard: Dashboard = insert(
        db,
        owned().with("title", text("Main Dashboard")).with("is_default", true).with("layout", layout.to_string()),
    )?;
    for (z_index, (kind, title, [x, y, width, height])) in (1..).zip(WIDGETS) {
        let [x, y, width, height] = [x, y, width, height].map(Pixels);
        insert::<Widget>(
            db,
            Fields::default()
                .with("dashboard_id", text(dashboard.id()))
                .with("group_id", text(group.id()))
                .with("type", text(kind))
                .with("default_title", text(title))
                .with("position", frame(&WidgetPosition { x, y, width, height, z_index: Some(z_index) }))
                .with("config", text("{}"))
                .with("show_group_selector", true)
                .with("is_visible", true)
                .with("is_minimized", false),
        )?;
    }
    Ok(())
}
