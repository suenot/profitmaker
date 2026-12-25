//! When an order that waits is due. Nothing here knows the clock or the network.

use crate::contract::{ConditionalKind, ConditionalOrder, DistanceStep, Reach, Side, TsUs};

/// What a price means for an order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Verdict {
    Waits,
    /// The best price so far: a trailing stop moves with it.
    Best(f64),
    Due,
}

/// From which side the price comes to an order that closes a position.
pub fn closes_when(kind: ConditionalKind, side: Side) -> Reach {
    if (kind == ConditionalKind::TakeProfit) == (side == Side::Sell) { Reach::Above } else { Reach::Below }
}

/// The price this many percent away from the entry.
pub fn level_at_distance(when: Reach, entry: f64, percent: f64) -> f64 {
    let level = moved(entry, percent, when);
    // 100 * 1.1 is 110.00000000000001: twelve digits are enough for any price.
    format!("{level:.11e}").parse().unwrap_or(level)
}

fn moved(price: f64, percent: f64, way: Reach) -> f64 {
    match way {
        Reach::Above => price * (1.0 + percent / 100.0),
        Reach::Below => price * (1.0 - percent / 100.0),
    }
}

pub fn judge(order: &ConditionalOrder, price: f64) -> Verdict {
    if !price.is_finite() || price <= 0.0 {
        return Verdict::Waits;
    }
    let reached = |level: f64| match order.when {
        Reach::Above => price >= level,
        Reach::Below => price <= level,
    };
    if order.kind != ConditionalKind::TrailingStop {
        return if order.trigger_price.is_some_and(reached) { Verdict::Due } else { Verdict::Waits };
    }
    let before = order.peak_price.unwrap_or(price);
    let best = match order.when {
        Reach::Above => before.min(price),
        Reach::Below => before.max(price),
    };
    let level = match (order.trail_percent, order.trail_amount, order.when) {
        (Some(percent), _, way) => moved(best, percent, way),
        (None, Some(amount), Reach::Above) => best + amount,
        (None, Some(amount), Reach::Below) => best - amount,
        (None, None, _) => return Verdict::Waits,
    };
    if reached(level) {
        Verdict::Due
    } else if order.peak_price == Some(best) {
        Verdict::Waits
    } else {
        Verdict::Best(best)
    }
}

/// Moves the level to the step in force now. Says whether that changed the order.
pub fn apply_step(order: &mut ConditionalOrder, now_us: TsUs) -> bool {
    let age = now_us - order.created_ts_us;
    let Some(percent) = order.steps.as_deref().and_then(|steps| in_force(steps, age)) else { return false };
    let (level, now) = match (order.kind, order.entry_price) {
        (ConditionalKind::TrailingStop, _) => (&mut order.trail_percent, percent),
        (_, Some(entry)) => (&mut order.trigger_price, level_at_distance(order.when, entry, percent)),
        (_, None) => return false,
    };
    level.replace(now) != Some(now)
}

fn in_force(steps: &[DistanceStep], age_us: TsUs) -> Option<f64> {
    steps.iter().rev().find(|step| step.after_us <= age_us).or(steps.first()).map(|step| step.percent)
}

/// When the next step comes into force.
pub fn next_step(order: &ConditionalOrder, now_us: TsUs) -> Option<TsUs> {
    let steps = order.steps.iter().flatten();
    steps.map(|step| order.created_ts_us + step.after_us).find(|at| *at > now_us)
}

#[cfg(test)]
mod tests {
    use super::super::testing::waiting;
    use super::*;
    use crate::time::SECOND;

    #[test]
    fn a_level_is_reached_from_its_side() {
        let mut order = waiting(ConditionalKind::Trigger, Side::Buy).order;
        for (when, due, waits) in [(Reach::Above, [100.0, 101.0], 99.9), (Reach::Below, [100.0, 99.0], 100.1)] {
            order.when = when;
            order.trigger_price = Some(100.0);
            assert!(due.iter().all(|price| judge(&order, *price) == Verdict::Due), "{when:?}");
            assert_eq!(judge(&order, waits), Verdict::Waits);
        }
        for price in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            order.when = if price > 0.0 { Reach::Above } else { Reach::Below };
            assert_eq!(judge(&order, price), Verdict::Waits, "{price}");
        }
    }

    #[test]
    fn a_trailing_stop_follows_the_best_price() {
        let mut order = waiting(ConditionalKind::TrailingStop, Side::Sell).order;
        order.trail_percent = Some(10.0);
        assert_eq!(judge(&order, 100.0), Verdict::Best(100.0));
        order.peak_price = Some(120.0);
        assert_eq!(
            [110.0, 125.0, 108.0].map(|price| judge(&order, price)),
            [Verdict::Waits, Verdict::Best(125.0), Verdict::Due]
        );

        let mut order = waiting(ConditionalKind::TrailingStop, Side::Buy).order;
        order.trail_amount = Some(5.0);
        order.peak_price = Some(80.0);
        assert_eq!(
            [84.0, 79.0, 85.0].map(|price| judge(&order, price)),
            [Verdict::Waits, Verdict::Best(79.0), Verdict::Due]
        );
    }

    #[test]
    fn a_distance_from_the_entry() {
        let level = |kind, side| level_at_distance(closes_when(kind, side), 100.0, 10.0);
        assert_eq!(level(ConditionalKind::TakeProfit, Side::Sell), 110.0);
        assert_eq!(level(ConditionalKind::StopLoss, Side::Sell), 90.0);
        assert_eq!(level(ConditionalKind::TakeProfit, Side::Buy), 90.0);
        assert_eq!(level(ConditionalKind::StopLoss, Side::Buy), 110.0);
        assert_eq!(level_at_distance(Reach::Below, 0.000_012_345, 0.5), 0.000_012_283_275);
    }

    #[test]
    fn steps_come_into_force_by_the_age_of_the_order() {
        let mut order = waiting(ConditionalKind::StopLoss, Side::Sell).order;
        let step = |seconds: i64, percent| DistanceStep { after_us: seconds * SECOND, percent };
        order.steps = Some(vec![step(0, 10.0), step(30, 2.0), step(60, 0.5)]);
        order.entry_price = Some(100.0);
        let set = order.created_ts_us;
        let at = |order: &mut ConditionalOrder, seconds| {
            let now = set + seconds * SECOND;
            (apply_step(order, now), order.trigger_price, next_step(order, now).map(|at| (at - set) / SECOND))
        };
        assert_eq!(at(&mut order, 0), (true, Some(90.0), Some(30)));
        assert_eq!(at(&mut order, 29), (false, Some(90.0), Some(30)));
        assert_eq!(at(&mut order, 30), (true, Some(98.0), Some(60)));
        assert_eq!(at(&mut order, 600), (true, Some(99.5), None));

        order.kind = ConditionalKind::TrailingStop;
        assert!(apply_step(&mut order, set));
        assert_eq!(order.trail_percent, Some(10.0));
    }
}
