use std::path::PathBuf;

use tokio::sync::Mutex;

use crate::codex::config as codex_config;
use crate::storage::write_settings;
use crate::types::AppSettings;
use crate::utils::normalize_windows_namespace_path;

pub(crate) async fn get_app_settings_core(app_settings: &Mutex<AppSettings>) -> AppSettings {
    app_settings.lock().await.clone()
}

pub(crate) async fn update_app_settings_core(
    mut settings: AppSettings,
    app_settings: &Mutex<AppSettings>,
    settings_path: &PathBuf,
) -> Result<AppSettings, String> {
    settings.global_worktrees_folder = settings
        .global_worktrees_folder
        .map(|path| normalize_windows_namespace_path(&path));
    let mut current = app_settings.lock().await;
    write_settings(settings_path, &settings)?;
    *current = settings.clone();
    Ok(settings)
}

pub(crate) fn get_codex_config_path_core() -> Result<String, String> {
    codex_config::config_toml_path()
        .ok_or_else(|| "Unable to resolve CODEX_HOME".to_string())
        .and_then(|path| {
            path.to_str()
                .map(|value| value.to_string())
                .ok_or_else(|| "Unable to resolve CODEX_HOME".to_string())
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::shared::agents_config_core::{
        get_agents_settings_core, set_agents_core_settings_core, SetAgentsCoreInput,
    };
    use std::{fs, process::Command};

    // A child process keeps CODEX_HOME changes away from parallel tests.
    pub(crate) fn isolated(test: &str) -> Option<PathBuf> {
        if let Some(dir) = std::env::var_os("MONITOR_CONFIG_FIXTURE") {
            let root = PathBuf::from(dir);
            assert!(root.starts_with(std::env::temp_dir()));
            // Windows can return an 8.3 alias for the temporary directory.
            assert_eq!(
                std::env::current_dir().unwrap().canonicalize().unwrap(),
                root.canonicalize().unwrap()
            );
            assert_eq!(
                crate::codex::home::resolve_default_codex_home(),
                Some(root.clone())
            );
            return Some(root);
        }
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .arg(test)
            .env("MONITOR_CONFIG_FIXTURE", &root)
            .env("CODEX_HOME", &root)
            .env("HOME", &root)
            .current_dir(&root)
            .output()
            .unwrap();
        fs::remove_dir_all(root).unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        None
    }

    #[test]
    fn config_fixture_app_preferences() {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(async {
                let Some(root) = isolated("config_fixture_app_preferences") else {
                    return;
                };
                let path = root.join("config.toml");
                let state = Mutex::new(AppSettings::default());
                let prefs = root.join("settings.json");
                for contents in [
                    None,
                    Some(
                        "# preserve\npersonality='pragmatic'\n[features]\nsteer=false\napps=true\n",
                    ),
                    Some("invalid = ["),
                ] {
                    if let Some(s) = contents {
                        fs::write(&path, s).unwrap();
                    }
                    fs::write(
                        &prefs,
                        r#"{"steerEnabled":false,"followUpMessageBehavior":"queue"}"#,
                    )
                    .unwrap();
                    *state.lock().await = crate::storage::read_settings(&prefs).unwrap();
                    let mut settings = get_app_settings_core(&state).await;
                    assert_eq!(settings.follow_up_message_behavior, "queue");
                    settings.theme = "dark".into();
                    settings.follow_up_message_behavior = "steer".into();
                    update_app_settings_core(settings, &state, &prefs)
                        .await
                        .unwrap();
                    assert_eq!(
                        crate::storage::read_settings(&prefs)
                            .unwrap()
                            .follow_up_message_behavior,
                        "steer"
                    );
                    assert_eq!(fs::read_to_string(&path).ok().as_deref(), contents);
                }
            });
    }

    #[test]
    fn config_fixture_duplicate_alias() {
        let Some(root) = isolated("config_fixture_duplicate_alias") else {
            return;
        };
        let path = root.join("config.toml");
        let original = "[agents]\nmax_threads=3\nmax_concurrent_threads_per_session=16\n";
        fs::write(&path, original).unwrap();
        let input: SetAgentsCoreInput =
            serde_json::from_str(r#"{"multiAgentEnabled":true,"maxThreads":8,"maxDepth":2}"#)
                .unwrap();
        assert!(set_agents_core_settings_core(input)
            .unwrap_err()
            .contains("max_threads"));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }

    #[test]
    fn config_fixture_large_limits() {
        let Some(root) = isolated("config_fixture_large_limits") else {
            return;
        };
        fs::write(
            root.join("config.toml"),
            "[agents]\nmax_concurrent_threads_per_session=16\nmax_depth=5\n",
        )
        .unwrap();
        let settings = get_agents_settings_core().unwrap();
        assert_eq!((settings.max_threads, settings.max_depth), (16, 5));
    }

    #[test]
    fn config_fixture_patch_roundtrip() {
        let Some(root) = isolated("config_fixture_patch_roundtrip") else {
            return;
        };
        let file = root.join("config.toml");
        let patch = |field: &str, value: serde_json::Value| {
            set_agents_core_settings_core(
                serde_json::from_value(serde_json::json!({"field":field,"value":value})).unwrap(),
            )
        };
        let empty = get_agents_settings_core().unwrap();
        assert_eq!(empty.configured_enabled, None);
        assert_eq!(empty.configured_max_threads, None);
        assert_eq!(empty.configured_max_depth, None);
        patch("enabled", serde_json::Value::Null).unwrap();
        assert!(!file.exists());
        let legacy = "[features]\nmulti_agent=false\nmulti_agent_v2=true\n[agents]\n# threads\nmax_threads = 16 # limit\nmax_depth=5\n[agents.review]\nunknown = 'keep'\n";
        fs::write(&file, legacy).unwrap();
        let settings = patch("enabled", false.into()).unwrap();
        assert_eq!(settings.configured_enabled, Some(false));
        assert_eq!(settings.legacy_multi_agent, Some(false));
        assert_eq!(settings.configured_max_threads.as_deref(), Some("16"));
        assert!(settings.legacy_max_threads);
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            legacy.replace("[agents.review]", "enabled = false\n[agents.review]")
        );
        patch("enabled", serde_json::Value::Null).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), legacy);
        for (key, value) in [
            ("maxDepth", 2147483648_i64.into()),
            ("maxThreads", 0.into()),
            ("maxThreads", (-1).into()),
            ("maxThreads", "1.5".into()),
            ("enabled", 1.into()),
        ] {
            assert!(patch(key, value).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), legacy);
        }
        let settings = patch("maxThreads", "9223372036854775807".into()).unwrap();
        assert_eq!(
            settings.configured_max_threads.as_deref(),
            Some("9223372036854775807")
        );
        let contents = fs::read_to_string(&file).unwrap();
        assert!(!contents.contains("max_threads"));
        assert!(contents.contains(
            "# threads\nmax_concurrent_threads_per_session = 9223372036854775807 # limit"
        ));
        assert!(contents.contains("unknown = 'keep'"));
        assert_eq!(
            patch("maxDepth", (-1).into()).unwrap().configured_max_depth,
            Some(-1)
        );
        assert_eq!(
            patch("maxDepth", serde_json::Value::Null)
                .unwrap()
                .configured_max_depth,
            None
        );
        assert_eq!(
            patch("maxThreads", serde_json::Value::Null)
                .unwrap()
                .configured_max_threads,
            None
        );
    }

    #[test]
    fn config_fixture_role_lifecycle() {
        use crate::shared::agents_config_core::*;
        let Some(root) = isolated("config_fixture_role_lifecycle") else {
            return;
        };
        let config = root.join("config.toml");
        let outside = root.join("external.toml");
        let original = "# original\nmodel='private'\n";
        fs::write(&outside, original).unwrap();
        let global = "[agents.external]\nconfig_file='external.toml'\ncustom='retain'\n";
        fs::write(&config, global).unwrap();
        let create = |name: &str| {
            create_agent_core(
                serde_json::from_value(serde_json::json!({"name":name,"description":"Example"}))
                    .unwrap(),
            )
        };
        assert!(create("enabled").is_err());
        let no_description =
            create_agent_core(serde_json::from_str(r#"{"name":"plain"}"#).unwrap()).unwrap();
        assert_eq!(
            no_description
                .agents
                .iter()
                .find(|agent| agent.name == "plain")
                .unwrap()
                .description
                .as_deref(),
            Some("plain")
        );
        delete_agent_core(DeleteAgentInput {
            name: "plain".into(),
            delete_managed_file: Some(true),
        })
        .unwrap();
        create("reader").unwrap();
        let cleared = update_agent_core(
            serde_json::from_value(serde_json::json!({
                "originalName": "reader", "name": "reader",
                "description": null, "keepDescription": false
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            cleared
                .agents
                .iter()
                .find(|a| a.name == "reader")
                .and_then(|a| a.description.as_deref()),
            Some("reader")
        );
        let path = root.join("agents/reader.toml");
        let content = fs::read_to_string(&path).unwrap();
        assert!(!content.contains("model"));
        fs::write(&path, original).unwrap();
        assert!(write_agent_config_toml_core("reader", "model='stale'", Some(&content)).is_err());
        assert!(write_agent_config_toml_core("reader", "private = [", Some(original)).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        let update = |name: &str, next: &str| {
            update_agent_core(serde_json::from_value(serde_json::json!({
            "originalName":name,"name":next,"description":"Renamed","developerInstructions":"Read carefully"
        })).unwrap())
        };
        update("reader", "reviewer").unwrap();
        assert!(!path.exists());
        let edited = read_agent_config_toml_core("reviewer").unwrap();
        assert!(edited.starts_with(original));
        assert!(edited.contains("Read carefully"));
        assert!(fs::read_to_string(&config).unwrap().contains(global));
        assert!(update("external", "writer").is_err());
        assert!(read_agent_config_toml_core("external").is_err());
        assert!(write_agent_config_toml_core("external", "", None).is_err());
        for name in ["external", "reviewer"] {
            delete_agent_core(DeleteAgentInput {
                name: name.into(),
                delete_managed_file: Some(true),
            })
            .unwrap();
        }
        assert!(!root.join("agents/reviewer.toml").exists());
        assert_eq!(fs::read_to_string(&outside).unwrap(), original);
        assert!(get_agents_settings_core().unwrap().agents.is_empty());
        fs::write(&config,"[agents.a]\nconfig_file='agents/shared.toml'\n[agents.b]\nconfig_file='./agents/shared.toml'\n").unwrap();
        fs::write(root.join("agents/shared.toml"), original).unwrap();
        assert!(update("a", "c").is_err());
        delete_agent_core(DeleteAgentInput {
            name: "a".into(),
            delete_managed_file: Some(true),
        })
        .unwrap();
        assert_eq!(read_agent_config_toml_core("b").unwrap(), original);
    }

    #[test]
    fn config_fixture_raw_conflict() {
        use crate::files::policy::{FileKind, FileScope};
        let Some(root) = isolated("config_fixture_raw_conflict") else {
            return;
        };
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let path = root.join("config.toml");
            let raw = "model='original'";
            fs::write(&path, raw).unwrap();
            let workspaces = Mutex::default();
            let save = |text: &str, expected: &str| {
                crate::shared::files_core::file_write_core(
                    &workspaces,
                    FileScope::Global,
                    FileKind::Config,
                    None,
                    text.into(),
                    Some(expected.to_owned()),
                )
            };
            assert!(save("model='x'", "").await.is_err());
            assert!(save("[", raw).await.is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
            save("model='updated'", raw).await.unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), "model='updated'");
        });
    }
}
