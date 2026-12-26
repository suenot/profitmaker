//! The commands of modules.

use std::sync::Arc;

use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{Answered, answer, parse};
use crate::app::{App, Caller};
use crate::contract::{ApiError, ErrorCode};
use crate::modules::{Answer, Change};

#[derive(Deserialize)]
struct Search {
    query: String,
}

#[derive(Deserialize)]
struct Install {
    name: Option<String>,
    version: Option<String>,
    url: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    id: String,
}

pub async fn run(
    app: &Arc<App>,
    caller: &Caller,
    operator_token: Option<&str>,
    name: &str,
    input: Value,
) -> Result<Answered, ApiError> {
    let allowed = || match app.modules.refusal(caller.manages_modules(), operator_token) {
        Some(refused) => Err(failure(&refused)),
        None => Ok(()),
    };
    let done = match name {
        "modules.search" => {
            let Search { query } = parse(input)?;
            let found = succeeded(app.modules.search(&query).await)?;
            let results: Vec<Value> =
                found["results"].as_array().into_iter().flatten().filter_map(search_result).collect();
            return answer(&json!({ "results": results }), None);
        }
        "modules.install" => {
            let package = package(parse(input)?)?;
            allowed()?;
            app.modules.install(package).await
        }
        "modules.enable" | "modules.disable" => {
            let Named { id } = parse(input)?;
            allowed()?;
            let change = if name == "modules.enable" { Change::Enable } else { Change::Disable };
            app.modules.change(change, &id).await
        }
        _ => return Err(super::not_served(name)),
    };
    answer(&json!({ "ok": true, "result": succeeded(done)? }), None)
}

fn package(asked: Install) -> Result<Value, ApiError> {
    let refuse = |field: &str, reason: &str| Err(ApiError::with(ErrorCode::BadRequest, format!("{field}: {reason}")));
    if asked.name.is_some() == asked.url.is_some() {
        return refuse("name", "give a package name or the link of a module archive, one of the two");
    }
    if asked.url.is_some() && asked.version.is_some() {
        return refuse("version", "a link already leads to one version");
    }
    let given = [("name", asked.name), ("version", asked.version), ("url", asked.url)];
    Ok(given
        .into_iter()
        .filter_map(|(name, value)| Some((name.to_owned(), value?.into())))
        .collect::<Map<_, _>>()
        .into())
}

/// A package as the contract describes it. The registry adds more, and not always what it promises.
fn search_result(found: &Value) -> Option<Value> {
    let mut result = Map::new();
    for name in ["name", "version"] {
        result.insert(name.to_owned(), found[name].as_str()?.into());
    }
    if let Some(description) = found["description"].as_str() {
        result.insert("description".to_owned(), description.into());
    }
    if let Some(keywords) = found["keywords"].as_array() {
        result.insert("keywords".to_owned(), keywords.iter().filter(|word| word.is_string()).cloned().collect());
    }
    if let Some(source @ ("catalog" | "npm")) = found["source"].as_str() {
        result.insert("source".to_owned(), source.into());
    }
    Some(result.into())
}

fn succeeded(answer: Answer) -> Result<Value, ApiError> {
    if answer.status.is_success() { Ok(answer.body) } else { Err(failure(&answer)) }
}

fn failure(answer: &Answer) -> ApiError {
    let code = match answer.status {
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => ErrorCode::BadRequest,
        StatusCode::UNAUTHORIZED => ErrorCode::Unauthorized,
        StatusCode::FORBIDDEN => ErrorCode::Forbidden,
        StatusCode::NOT_FOUND => ErrorCode::NotFound,
        StatusCode::CONFLICT => ErrorCode::Conflict,
        StatusCode::TOO_MANY_REQUESTS => ErrorCode::RateLimited,
        StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE => ErrorCode::UpstreamUnavailable,
        StatusCode::GATEWAY_TIMEOUT => ErrorCode::Timeout,
        _ => return ApiError::new(ErrorCode::Internal),
    };
    let error = answer.body["error"].as_str().unwrap_or("the change failed");
    match answer.body["details"].as_str() {
        Some(details) => ApiError::with(code, format!("{error}: {details}")),
        None => ApiError::with(code, error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(input: Value) -> Result<Value, ErrorCode> {
        package(serde_json::from_value(input).unwrap()).map_err(|error| error.code)
    }

    #[test]
    fn a_package_comes_from_the_registry_or_from_a_link() {
        let named = json!({ "name": "a", "version": "1.0.0" });
        assert_eq!(asked(named.clone()), Ok(named));
        assert_eq!(asked(json!({ "url": "https://x/a.tgz" })), Ok(json!({ "url": "https://x/a.tgz" })));
        for input in [json!({}), json!({ "name": "a", "url": "u" }), json!({ "url": "u", "version": "1.0.0" })] {
            assert_eq!(asked(input), Err(ErrorCode::BadRequest));
        }
    }

    #[test]
    fn a_search_result_keeps_what_the_contract_knows() {
        let found = json!({ "name": "a", "version": "1.0.0", "keywords": ["x", 7], "source": "other", "score": 1 });
        assert_eq!(search_result(&found), Some(json!({ "name": "a", "version": "1.0.0", "keywords": ["x"] })));
        assert_eq!(search_result(&json!({ "name": "a" })), None);
    }
}
