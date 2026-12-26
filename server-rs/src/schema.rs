//! Checks JSON against the part of JSON Schema that the contract uses, and fills in defaults.

use regex_lite::Regex;
use serde_json::{Map, Value};

/// Checks `value` against `schema`; an error names the field: `market: expected one of ...`.
/// `$ref` is looked up inside the same schema.
pub fn check(schema: &Value, value: &mut Value) -> Result<(), String> {
    Checker { root: schema }.check(schema, value, &mut Vec::new()).map_err(|(path, reason)| {
        let place = if path.is_empty() { "input".to_owned() } else { path.join(".") };
        format!("{place}: {reason}")
    })
}

/// Follows `$ref` to the schema it names.
pub fn resolve<'a>(root: &'a Value, schema: &'a Value) -> &'a Value {
    let target = schema.get("$ref").and_then(Value::as_str).and_then(|name| root.pointer(name.strip_prefix('#')?));
    target.map_or(schema, |target| resolve(root, target))
}

type Failure = (Vec<String>, String);

struct Checker<'a> {
    root: &'a Value,
}

impl Checker<'_> {
    fn check(&self, schema: &Value, value: &mut Value, path: &mut Vec<String>) -> Result<(), Failure> {
        let schema = resolve(self.root, schema);
        let fail = |path: &[String], reason: String| Err((path.to_vec(), reason));
        if let Some(options) = schema.get("anyOf").or_else(|| schema.get("oneOf")).and_then(Value::as_array) {
            return self.any_of(options, value, path);
        }
        if let Some(expected) = schema.get("const").filter(|expected| *expected != value) {
            return fail(path, format!("expected {expected}"));
        }
        if let Some(options) = schema.get("enum").and_then(Value::as_array)
            && !options.contains(value)
        {
            let names: Vec<String> = options.iter().map(Value::to_string).collect();
            return fail(path, format!("expected one of {}", names.join(", ")));
        }
        let kinds: Vec<&str> = match schema.get("type") {
            Some(Value::String(kind)) => vec![kind],
            Some(Value::Array(kinds)) => kinds.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        if !kinds.is_empty() && !kinds.iter().any(|kind| is_kind(value, kind)) {
            return fail(path, format!("expected {}, got {}", kinds.join(" or "), kind_of(value)));
        }
        if schema.get("type").is_some_and(|kind| kind == "integer") && !value.is_i64() && !value.is_u64() {
            // 1.0 is an integer in JSON, but not for serde.
            *value = Value::from(value.as_f64().unwrap_or_default() as i64);
        }
        match value {
            Value::Object(object) => self.object(schema, object, path),
            Value::Array(items) => {
                if let Some(reason) = size(schema, items.len(), "minItems", "maxItems", "items") {
                    return fail(path, reason);
                }
                let Some(item_schema) = schema.get("items") else { return Ok(()) };
                for (i, item) in items.iter_mut().enumerate() {
                    self.within(i.to_string(), item_schema, item, path)?;
                }
                Ok(())
            }
            Value::String(text) => match string(schema, text) {
                Some(reason) => fail(path, reason),
                None => Ok(()),
            },
            Value::Number(number) => match range(schema, number.as_f64().unwrap_or(f64::NAN)) {
                Some(reason) => fail(path, reason),
                None => Ok(()),
            },
            Value::Null | Value::Bool(_) => Ok(()),
        }
    }

    fn within(&self, key: String, schema: &Value, value: &mut Value, path: &mut Vec<String>) -> Result<(), Failure> {
        path.push(key);
        self.check(schema, value, path)?;
        path.pop();
        Ok(())
    }

    fn any_of(&self, options: &[Value], value: &mut Value, path: &[String]) -> Result<(), Failure> {
        // The option that got furthest says best what is wrong.
        let mut closest: Option<Failure> = None;
        for option in options {
            let mut attempt = value.clone();
            match self.check(option, &mut attempt, &mut path.to_vec()) {
                Ok(()) => {
                    *value = attempt;
                    return Ok(());
                }
                Err(failure) if closest.as_ref().is_none_or(|best| failure.0.len() > best.0.len()) => {
                    closest = Some(failure)
                }
                Err(_) => {}
            }
        }
        Err(closest.unwrap_or_else(|| (path.to_vec(), "nothing is accepted here".to_owned())))
    }

    fn object(&self, schema: &Value, object: &mut Map<String, Value>, path: &mut Vec<String>) -> Result<(), Failure> {
        let none = Map::new();
        let properties = schema.get("properties").and_then(Value::as_object).unwrap_or(&none);
        for (key, property) in properties {
            if !object.contains_key(key)
                && let Some(default) = property.get("default")
            {
                object.insert(key.clone(), default.clone());
            }
        }
        for key in schema.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            if !object.contains_key(key) {
                path.push(key.to_owned());
                return Err((path.clone(), "required".to_owned()));
            }
        }
        let rest = schema.get("additionalProperties");
        if rest.is_none() && !properties.is_empty() {
            // Fields the contract does not name are dropped.
            object.retain(|key, _| properties.contains_key(key));
        }
        for (key, value) in object.iter_mut() {
            if let Some(names) = schema.get("propertyNames") {
                self.within(key.clone(), names, &mut Value::String(key.clone()), path)?;
            }
            match (properties.get(key), rest) {
                (Some(property), _) => self.within(key.clone(), property, value, path)?,
                (None, Some(Value::Bool(false))) => {
                    path.push(key.clone());
                    return Err((path.clone(), "unknown field".to_owned()));
                }
                (None, Some(rest @ Value::Object(_))) => self.within(key.clone(), rest, value, path)?,
                _ => {}
            }
        }
        Ok(())
    }
}

fn is_kind(value: &Value, kind: &str) -> bool {
    match kind {
        "integer" => value.as_f64().is_some_and(|n| n.fract() == 0.0),
        "number" => value.is_number(),
        other => kind_of(value) == other,
    }
}

fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn size(schema: &Value, size: usize, min: &str, max: &str, unit: &str) -> Option<String> {
    let bound = |name: &str| schema.get(name).and_then(Value::as_u64);
    if let Some(min) = bound(min).filter(|min| (size as u64) < *min) {
        return Some(format!("needs at least {min} {unit}"));
    }
    bound(max).filter(|max| size as u64 > *max).map(|max| format!("at most {max} {unit}"))
}

fn string(schema: &Value, text: &str) -> Option<String> {
    if let Some(reason) = size(schema, text.chars().count(), "minLength", "maxLength", "characters") {
        return Some(reason);
    }
    let pattern = schema.get("pattern")?.as_str()?;
    let fits = Regex::new(pattern).is_ok_and(|regex| regex.is_match(text));
    (!fits).then(|| format!("does not match {pattern}"))
}

fn range(schema: &Value, number: f64) -> Option<String> {
    let bound = |name: &str| schema.get(name).and_then(Value::as_f64);
    if let Some(min) = bound("minimum").filter(|min| number < *min) {
        return Some(format!("must be at least {min}"));
    }
    if let Some(min) = bound("exclusiveMinimum").filter(|min| number <= *min) {
        return Some(format!("must be above {min}"));
    }
    if let Some(max) = bound("exclusiveMaximum").filter(|max| number >= *max) {
        return Some(format!("must be below {max}"));
    }
    bound("maximum").filter(|max| number > *max).map(|max| format!("must be at most {max}"))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn checked(schema: &Value, mut value: Value) -> Result<Value, String> {
        check(schema, &mut value).map(|()| value)
    }

    #[test]
    fn fills_defaults_and_names_the_field() {
        let schema = json!({
            "type": "object",
            "properties": {
                "exchange": { "type": "string", "minLength": 1, "maxLength": 4 },
                "market": { "default": "spot", "$ref": "#/$defs/Market" },
                "limit": { "type": "integer", "exclusiveMinimum": 0, "maximum": 10 }
            },
            "required": ["exchange"],
            "$defs": { "Market": { "type": "string", "enum": ["spot", "futures"] } }
        });
        assert_eq!(checked(&schema, json!({ "exchange": "a" })), Ok(json!({ "exchange": "a", "market": "spot" })));
        let whole = json!({ "exchange": "a", "market": "spot", "limit": 5 });
        assert_eq!(checked(&schema, json!({ "exchange": "a", "limit": 5.0 })), Ok(whole));
        let extra = json!({ "exchange": "a", "colour": 1 });
        assert_eq!(checked(&schema, extra), Ok(json!({ "exchange": "a", "market": "spot" })));
        let refused = |value: Value| checked(&schema, value).unwrap_err();
        assert_eq!(refused(json!({})), "exchange: required");
        assert_eq!(refused(json!([])), "input: expected object, got array");
        assert_eq!(refused(json!({ "exchange": "" })), "exchange: needs at least 1 characters");
        assert_eq!(refused(json!({ "exchange": "abcde" })), "exchange: at most 4 characters");
        assert_eq!(
            refused(json!({ "exchange": "a", "market": "moon" })),
            "market: expected one of \"spot\", \"futures\""
        );
        assert_eq!(refused(json!({ "exchange": "a", "limit": 0 })), "limit: must be above 0");
        assert_eq!(refused(json!({ "exchange": "a", "limit": 11 })), "limit: must be at most 10");
        assert_eq!(refused(json!({ "exchange": "a", "limit": 1.5 })), "limit: expected integer, got number");
    }

    #[test]
    fn looks_inside_arrays_maps_and_options() {
        let schema = json!({
            "type": "object",
            "properties": {
                "symbols": { "type": "array", "minItems": 1, "items": { "type": "string" } },
                "tags": { "type": "object", "propertyNames": { "maxLength": 2 }, "additionalProperties": { "type": "number" } },
                "note": { "type": ["string", "null"], "maxLength": 3 },
                "size": { "anyOf": [{ "type": "object", "properties": { "w": { "type": "number" } }, "required": ["w"] }, { "type": "null" }] }
            },
            "additionalProperties": false
        });
        assert!(checked(&schema, json!({ "symbols": ["a"], "tags": { "x": 1 }, "note": null, "size": null })).is_ok());
        let refused = |value: Value| checked(&schema, value).unwrap_err();
        assert_eq!(refused(json!({ "symbols": ["a", 1] })), "symbols.1: expected string, got number");
        assert_eq!(refused(json!({ "symbols": [] })), "symbols: needs at least 1 items");
        assert_eq!(refused(json!({ "tags": { "x": "1" } })), "tags.x: expected number, got string");
        assert_eq!(refused(json!({ "tags": { "long": 1 } })), "tags.long: at most 2 characters");
        assert_eq!(refused(json!({ "note": 1 })), "note: expected string or null, got number");
        assert_eq!(refused(json!({ "note": "long" })), "note: at most 3 characters");
        assert_eq!(refused(json!({ "size": { "w": "1" } })), "size.w: expected number, got string");
        assert_eq!(refused(json!({ "colour": 1 })), "colour: unknown field");
    }
}
