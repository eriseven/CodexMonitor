use base64::Engine;
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub(crate) struct AuthAccount {
    pub(crate) email: Option<String>,
    pub(crate) plan_type: Option<String>,
}

pub(crate) fn build_account_response(
    response: Option<Value>,
    read_fallback: impl FnOnce() -> Option<AuthAccount>,
) -> Value {
    let response = response.filter(|value| value.get("error").is_none_or(Value::is_null));
    let payload = response
        .as_ref()
        .map(|value| value.get("result").unwrap_or(value));
    let logged_out = payload
        .and_then(|value| value.get("account"))
        .is_some_and(Value::is_null);
    let mut account = response
        .as_ref()
        .and_then(extract_account_map)
        .unwrap_or_default();

    // An explicit null is authoritative. Enrich only legacy ChatGPT responses
    // that carry no identity, so a stale file cannot supply another user's data.
    let partial_chatgpt = account.get("type").and_then(Value::as_str) == Some("chatgpt")
        && !account.contains_key("email")
        && !account.contains_key("planType");
    if !logged_out && (account.is_empty() || partial_chatgpt) {
        if let Some(fallback) = read_fallback() {
            account.insert("type".into(), Value::String("chatgpt".into()));
            if let Some(email) = fallback.email {
                account.insert("email".into(), Value::String(email));
            }
            if let Some(plan) = fallback.plan_type {
                account.insert("planType".into(), Value::String(plan));
            }
        }
    }

    let account_value = if account.is_empty() {
        Value::Null
    } else {
        Value::Object(account)
    };
    let mut result = Map::new();
    result.insert("account".to_string(), account_value);
    if let Some(requires_openai_auth) = response.as_ref().and_then(extract_requires_openai_auth) {
        result.insert(
            "requiresOpenaiAuth".to_string(),
            Value::Bool(requires_openai_auth),
        );
    }
    Value::Object(result)
}

pub(crate) fn read_auth_account(codex_home: Option<PathBuf>) -> Option<AuthAccount> {
    let codex_home = codex_home?;
    let auth_path = codex_home.join("auth.json");
    let data = fs::read(auth_path).ok()?;
    let auth_value: Value = serde_json::from_slice(&data).ok()?;
    let tokens = auth_value.get("tokens")?;
    let id_token = tokens
        .get("idToken")
        .or_else(|| tokens.get("id_token"))
        .and_then(|value| value.as_str())?;
    let payload = decode_jwt_payload(id_token)?;

    let auth_dict = payload
        .get("https://api.openai.com/auth")
        .and_then(|value| value.as_object());
    let profile_dict = payload
        .get("https://api.openai.com/profile")
        .and_then(|value| value.as_object());
    let plan = normalize_string(
        auth_dict
            .and_then(|dict| dict.get("chatgpt_plan_type"))
            .or_else(|| payload.get("chatgpt_plan_type")),
    );
    let email = normalize_string(
        payload
            .get("email")
            .or_else(|| profile_dict.and_then(|dict| dict.get("email"))),
    );

    if email.is_none() && plan.is_none() {
        return None;
    }

    Some(AuthAccount {
        email,
        plan_type: plan,
    })
}

fn extract_account_map(value: &Value) -> Option<Map<String, Value>> {
    let account = value
        .get("account")
        .or_else(|| value.get("result").and_then(|result| result.get("account")))
        .and_then(|value| value.as_object().cloned());
    if account.is_some() {
        return account;
    }
    let root = value.as_object()?;
    if root.contains_key("email") || root.contains_key("planType") || root.contains_key("type") {
        return Some(root.clone());
    }
    None
}

fn extract_requires_openai_auth(value: &Value) -> Option<bool> {
    value
        .get("requiresOpenaiAuth")
        .or_else(|| value.get("requires_openai_auth"))
        .or_else(|| {
            value
                .get("result")
                .and_then(|result| result.get("requiresOpenaiAuth"))
        })
        .or_else(|| {
            value
                .get("result")
                .and_then(|result| result.get("requires_openai_auth"))
        })
        .and_then(|value| value.as_bool())
}

fn decode_jwt_payload(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.as_bytes())
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload.as_bytes()))
        .ok()?;
    serde_json::from_slice(&decoded).ok()
}

fn normalize_string(value: Option<&Value>) -> Option<String> {
    value
        .and_then(|value| value.as_str())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fallback_account() -> AuthAccount {
        AuthAccount {
            email: Some("chatgpt@example.com".to_string()),
            plan_type: Some("plus".to_string()),
        }
    }

    fn result_account_map(value: &Value) -> Map<String, Value> {
        value
            .get("account")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default()
    }

    #[test]
    fn logout_wins_over_an_old_auth_file() {
        let result = json!({"account": null, "requiresOpenaiAuth": true});
        for response in [result.clone(), json!({"result": result})] {
            assert_eq!(
                build_account_response(Some(response), || panic!("unexpected auth file read")),
                result
            );
        }
    }

    #[test]
    fn rpc_errors_and_no_session_use_local_account() {
        for response in [None, Some(json!({"error": {"code": -32600}}))] {
            let result = build_account_response(response, || Some(fallback_account()));
            assert_eq!(result["account"]["email"], "chatgpt@example.com");
        }
        assert_eq!(
            build_account_response(None, || None),
            json!({"account": null})
        );
    }

    #[test]
    fn server_accounts_do_not_inherit_stale_fields() {
        for account in [
            json!({"type": "apiKey"}),
            json!({"type":"chatgpt", "email":null, "planType":"pro"}),
        ] {
            let response = json!({"result":{"account":account}});
            assert_eq!(
                build_account_response(Some(response), || Some(fallback_account()))["account"],
                account
            );
        }
    }

    #[test]
    fn build_account_response_does_not_fallback_for_apikey() {
        let response = Some(json!({
            "account": {
                "type": "apikey"
            }
        }));
        let result = build_account_response(response, || Some(fallback_account()));
        let account = result_account_map(&result);

        assert_eq!(account.get("type").and_then(Value::as_str), Some("apikey"));
        assert!(!account.contains_key("email"));
        assert!(!account.contains_key("planType"));
    }

    #[test]
    fn build_account_response_falls_back_when_account_missing() {
        let result = build_account_response(None, || Some(fallback_account()));
        let account = result_account_map(&result);

        assert_eq!(
            account.get("email").and_then(Value::as_str),
            Some("chatgpt@example.com"),
        );
        assert_eq!(
            account.get("planType").and_then(Value::as_str),
            Some("plus")
        );
        assert_eq!(account.get("type").and_then(Value::as_str), Some("chatgpt"));
    }

    #[test]
    fn build_account_response_allows_fallback_for_chatgpt_type() {
        let response = Some(json!({
            "account": {
                "type": "chatgpt"
            }
        }));
        let result = build_account_response(response, || Some(fallback_account()));
        let account = result_account_map(&result);

        assert_eq!(account.get("type").and_then(Value::as_str), Some("chatgpt"));
        assert_eq!(
            account.get("email").and_then(Value::as_str),
            Some("chatgpt@example.com"),
        );
        assert_eq!(
            account.get("planType").and_then(Value::as_str),
            Some("plus")
        );
    }
}
