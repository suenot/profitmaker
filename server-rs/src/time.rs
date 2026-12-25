//! Time in integer microseconds since the epoch, and the little calendar math the server needs.

use std::time::{SystemTime, UNIX_EPOCH};

pub const MS: i64 = 1_000;
pub const SECOND: i64 = 1_000 * MS;
pub const MINUTE: i64 = 60 * SECOND;
pub const HOUR: i64 = 60 * MINUTE;
pub const DAY: i64 = 24 * HOUR;

pub fn now_us() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    i64::try_from(since.as_micros()).unwrap_or(i64::MAX)
}

/// Days since 1970-01-01 of a calendar date (Howard Hinnant's algorithm). The month may run past 12.
pub fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year + (month - 1).div_euclid(12);
    let month = (month - 1).rem_euclid(12) + 1;
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let year_of_era = y.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

/// The (year, month, day) of a day since 1970-01-01.
pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day_of_year - (153 * shifted + 2) / 5 + 1)
}

/// ISO 8601 in UTC with milliseconds, as JavaScript prints it.
pub fn iso(us: i64) -> String {
    let (year, month, day) = civil_from_days(us.div_euclid(DAY));
    let of_day = us.rem_euclid(DAY);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        of_day / HOUR,
        of_day / MINUTE % 60,
        of_day / SECOND % 60,
        of_day / MS % 1_000
    )
}

/// A clock setting: integer microseconds, or ISO 8601 with a zone (`Z` or `+03:00`).
pub fn parse_clock(text: &str) -> Result<i64, String> {
    let text = text.trim();
    if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) {
        return text
            .parse()
            .ok()
            .filter(|us| *us > 0)
            .ok_or_else(|| format!("not a usable time in microseconds: {text}"));
    }
    parse_iso(text).ok_or_else(|| {
        format!("not an ISO 8601 time with a zone (2026-12-01T12:00:00Z) or integer microseconds: {text}")
    })
}

pub fn parse_iso(text: &str) -> Option<i64> {
    let (date, rest) = text.split_once('T')?;
    let mut date = date.split('-').map(|part| part.parse::<i64>().ok());
    let (year, month, day) = (date.next()??, date.next()??, date.next()??);
    let days = days_from_civil(year, month, day);
    if date.next().is_some() || year < 1970 || civil_from_days(days) != (year, month, day) {
        return None;
    }
    let zone_at = rest.find(['Z', '+', '-'])?;
    let (clock, zone) = rest.split_at(zone_at);
    let offset = match zone {
        "Z" => 0,
        _ => {
            let (hours, minutes) = zone[1..].split_once(':')?;
            let minutes = hours.parse::<i64>().ok().filter(|h| *h < 24)? * 60
                + minutes.parse::<i64>().ok().filter(|m| *m < 60)?;
            if zone.starts_with('-') { -minutes } else { minutes }
        }
    };
    let (clock, fraction) = clock.split_once('.').unwrap_or((clock, ""));
    let mut clock = clock.split(':').map(|part| part.parse::<i64>().ok());
    let (hour, minute, second) = (clock.next()??, clock.next()??, clock.next().unwrap_or(Some(0))?);
    if clock.next().is_some() || hour > 23 || minute > 59 || second > 59 || fraction.len() > 6 {
        return None;
    }
    let micros = if fraction.is_empty() { 0 } else { format!("{fraction:0<6}").parse::<i64>().ok()? };
    let us = days * DAY + hour * HOUR + (minute - offset) * MINUTE + second * SECOND + micros;
    (us > 0).then_some(us)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_go_both_ways() {
        for days in [-1, 0, 59, 60, 365, 11_016, 20_811, 47_540] {
            let (y, m, d) = civil_from_days(days);
            assert_eq!(days_from_civil(y, m, d), days);
        }
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(days_from_civil(2026, 13, 1), days_from_civil(2027, 1, 1));
    }

    #[test]
    fn iso_and_back() {
        let us = parse_clock("2026-12-01T12:30:05.123456Z").unwrap();
        assert_eq!(iso(us), "2026-12-01T12:30:05.123Z");
        assert_eq!(us % SECOND, 123_456);
        assert_eq!(parse_clock("2026-12-01T15:30:05.123456+03:00").unwrap(), us);
        assert_eq!(parse_clock(&us.to_string()).unwrap(), us);
    }

    #[test]
    fn refuses_what_is_not_a_time() {
        for text in
            ["", "soon", "2026-02-30T00:00:00Z", "2026-12-01T12:00:00", "2026-12-01", "0", "2026-12-01T25:00:00Z"]
        {
            assert!(parse_clock(text).is_err(), "{text}");
        }
    }
}
