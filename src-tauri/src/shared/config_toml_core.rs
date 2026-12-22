use std::path::Path;

use toml_edit::{value, Document, Item, Table};

use crate::files::ops::{read_with_policy, write_with_policy};
use crate::files::policy::{policy_for, FileKind, FileScope};

pub(crate) fn load_global_config_document(codex_home: &Path) -> Result<(bool, Document), String> {
    let policy = policy_for(FileScope::Global, FileKind::Config)?;
    let root = codex_home.to_path_buf();
    let response = read_with_policy(&root, policy)?;
    let document = if response.exists {
        parse_document(response.content.as_str())?
    } else {
        Document::new()
    };
    Ok((response.exists, document))
}

pub(crate) fn persist_global_config_document(
    codex_home: &Path,
    document: &Document,
    original: &str,
) -> Result<(), String> {
    let policy = policy_for(FileScope::Global, FileKind::Config)?;
    let root = codex_home.to_path_buf();
    let previous = read_with_policy(&root, policy)?;
    if previous.content != original {
        return Err("config.toml changed during editing. Refresh and retry.".into());
    }
    let mut rendered = document.to_string();
    if rendered == parse_document(&previous.content)?.to_string() {
        return Ok(());
    }
    if previous.exists
        && !original.is_empty()
        && !original.ends_with('\n')
        && rendered.ends_with('\n')
    {
        rendered.pop();
    }
    if previous.content.contains("\r\n") {
        rendered = rendered.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    if (!previous.exists || original.is_empty() || previous.content.ends_with('\n'))
        && !rendered.ends_with('\n')
    {
        rendered.push('\n');
    }
    write_with_policy(&root, policy, rendered.as_str())
}

pub(crate) fn parse_document(contents: &str) -> Result<Document, String> {
    contents.parse::<Document>().map_err(|err| {
        format!(
            "Failed to parse config.toml at byte {}",
            err.span().map_or(0, |s| s.start)
        )
    })
}

pub(crate) fn ensure_table<'a>(
    document: &'a mut Document,
    key: &str,
) -> Result<&'a mut Table, String> {
    if document.get(key).is_none() {
        document[key] = Item::Table(Table::new());
    }
    document[key]
        .as_table_mut()
        .ok_or_else(|| format!("`{key}` must be a table in config.toml"))
}

pub(crate) fn read_feature_flag(document: &Document, key: &str) -> Option<bool> {
    document
        .get("features")
        .and_then(Item::as_table_like)
        .and_then(|table| table.get(key))
        .and_then(Item::as_bool)
}

// Serialize read/modify/replace across feature, agent and raw file operations.
static CONFIG_WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn lock_config() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    CONFIG_WRITES
        .lock()
        .map_err(|_| "Config lock unavailable".to_string())
}

pub(crate) fn load_for_edit(root: &Path) -> Result<(String, Document), String> {
    let policy = policy_for(FileScope::Global, FileKind::Config)?;
    let original = read_with_policy(&root.to_path_buf(), policy)?.content;
    let document = parse_document(&original)?;
    for key in ["features", "agents"] {
        if document.get(key).is_some_and(|item| !item.is_table_like()) {
            return Err(format!("`{key}` must be a table in config.toml"));
        }
    }
    if let Some(agents) = document.get("agents").and_then(Item::as_table_like) {
        if agents.contains_key("max_threads")
            && agents.contains_key("max_concurrent_threads_per_session")
        {
            return Err("Conflicting agents.max_threads and agents.max_concurrent_threads_per_session. Keep only one in config.toml before editing.".into());
        }
    }
    Ok((original, document))
}

// Preserve key spacing and trailing comments, including on a migrated alias.
pub(crate) fn set_scalar(table: &mut Table, key: &str, mut next: Item) -> Result<(), String> {
    if let Some(current) = table.get_mut(key) {
        let old = current
            .as_value()
            .ok_or_else(|| format!("Invalid {key} in config.toml"))?;
        let new = next.as_value_mut().expect("scalar");
        if old.type_name() != new.type_name() {
            return Err(format!("Invalid {key} in config.toml"));
        }
        if old
            .as_integer()
            .zip(new.as_integer())
            .is_some_and(|(a, b)| a == b)
            || old
                .as_bool()
                .zip(new.as_bool())
                .is_some_and(|(a, b)| a == b)
            || old.as_str().zip(new.as_str()).is_some_and(|(a, b)| a == b)
        {
            return Ok(());
        }
        *new.decor_mut() = old.decor().clone();
        *current = next;
    } else {
        table[key] = next;
    }
    Ok(())
}

// toml_edit attaches leading comments to the key and end-of-line comments to
// its value. Keep both as standalone comments when restoring inheritance.
pub(crate) fn remove_override(document: &mut Document, section: &str, key: &str) {
    let Some(table) = document.get_mut(section).and_then(Item::as_table_mut) else {
        return;
    };
    let next = table
        .iter()
        .skip_while(|(name, _)| *name != key)
        .skip(1)
        .find(|(_, item)| item.is_value())
        .map(|(name, _)| name.to_owned());
    let Some((key, item)) = table.remove_entry(key) else {
        return;
    };
    let prefix = key.decor().prefix().and_then(|s| s.as_str()).unwrap_or("");
    let suffix = item
        .as_value()
        .and_then(|v| v.decor().suffix())
        .and_then(|s| s.as_str())
        .unwrap_or("");
    let mut comments = String::new();
    for line in prefix.lines().chain(suffix.lines()) {
        if line.trim_start().starts_with('#') {
            comments.push_str(line);
            comments.push('\n');
        }
    }
    if comments.is_empty() {
        return;
    }
    if let Some(decor) = next.and_then(|name| table.key_decor_mut(&name)) {
        comments.push_str(decor.prefix().and_then(|s| s.as_str()).unwrap_or(""));
        decor.set_prefix(comments);
    } else {
        comments.push_str(document.trailing().as_str().unwrap_or(""));
        document.set_trailing(comments);
    }
}

// CLI 0.179.0 removed/deprecated keys, including historical aliases.
pub(crate) fn obsolete_feature(key: &str) -> bool {
    matches!(
        key,
        "collab"
            | "apply_patch_freeform"
            | "apply_patch_preserve_line_endings"
            | "apps_mcp_path_override"
            | "code_mode_buffered_exec"
            | "code_mode_host_grpc"
            | "code_mode_tool_description_first"
            | "codex_git_commit"
            | "collaboration_modes"
            | "defer_environment_context"
            | "elevated_windows_sandbox"
            | "enable_fanout"
            | "experimental_windows_sandbox"
            | "external_migration"
            | "guardian_ext"
            | "guardian_native_action_framing"
            | "guardianv2.thread_context"
            | "image_detail_original"
            | "item_ids"
            | "js_repl"
            | "js_repl_tools_only"
            | "local_thread_store_shared_compression"
            | "multi_agent"
            | "multi_agent_mode"
            | "personality"
            | "plugin_discovery_prefetch"
            | "plugin_hooks"
            | "realtime_conversation"
            | "remote_compaction_v2"
            | "remote_control"
            | "remote_models"
            | "request_rule"
            | "resize_all_images"
            | "responses_websockets"
            | "responses_websockets_v2"
            | "search_tool"
            | "send_async_message"
            | "shell_zsh_fork"
            | "skill_env_var_dependency_prompt"
            | "skill_search"
            | "sqlite"
            | "stable_environment_tools"
            | "steer"
            | "terminal_resize_reflow"
            | "tool_search"
            | "tool_search_always_defer_mcp_tools"
            | "transcript_v2"
            | "tui_app_server"
            | "unavailable_dummy_tools"
            | "undo"
            | "unified_exec_zsh_fork"
            | "use_legacy_landlock"
            | "use_linux_sandbox_bwrap"
            | "web_search_cached"
            | "web_search_request"
            | "workspace_owner_usage_nudge"
            | "worktrees"
    )
}

pub(crate) fn write_feature(root: &Path, key: &str, enabled: Option<bool>) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty()
        || !key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'.')
        || obsolete_feature(key)
    {
        return Err("Unsupported or obsolete Codex feature".into());
    }
    let _guard = lock_config()?;
    let (original, mut document) = load_for_edit(root)?;
    if enabled.is_none() && !document.contains_key("features") {
        return Ok(());
    }
    let features = ensure_table(&mut document, "features")?;
    if let Some(enabled) = enabled {
        set_scalar(features, key, value(enabled))?;
    } else if features.get(key).is_some_and(|v| v.is_bool()) {
        remove_override(&mut document, "features", key);
    } else if features.contains_key(key) {
        return Err(format!("Invalid features.{key} in config.toml"));
    } else {
        return Ok(());
    }
    persist_global_config_document(root, &document, &original)
}

pub(crate) fn read_top_level_string(document: &Document, key: &str) -> Option<String> {
    let value = document.get(key).and_then(Item::as_str)?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn feature_writes_merge_latest_and_serialize() {
        let dir = fixture();
        let file = dir.join("config.toml");
        write_feature(&dir, "apps", None).unwrap();
        assert!(!file.exists());
        write_feature(&dir, "apps", Some(true)).unwrap();
        let extra =
            "# outside\n[agents.custom]\ndescription='keep'\n[profiles.mine]\nunknown = 1\n";
        fs::write(
            &file,
            format!(
                "personality='pragmatic'\n[features]\napps = true # note\nsteer=false\n{extra}"
            ),
        )
        .unwrap();
        std::thread::scope(|scope| {
            for key in ["apps", "unified_exec", "multi_agent_v2"] {
                let dir = &dir;
                scope.spawn(move || write_feature(dir, key, Some(false)).unwrap());
            }
        });
        let content = fs::read_to_string(&file).unwrap();
        assert!(content.contains("apps = false # note"));
        assert!(content.contains("steer=false"));
        assert!(content.contains("personality='pragmatic'"));
        assert!(content.contains(extra));
        for key in ["apps", "unified_exec", "multi_agent_v2"] {
            assert_eq!(
                read_feature_flag(&parse_document(&content).unwrap(), key),
                Some(false)
            );
        }
        write_feature(&dir, "apps", None).unwrap();
        assert_eq!(
            read_feature_flag(&load_for_edit(&dir).unwrap().1, "apps"),
            None
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn inherit_retains_comments_and_intervening_changes_abort_edits() {
        let root = fixture();
        let file = root.join("config.toml");
        fs::write(
            &file,
            "[features]\r\n# important\r\napps = false # local\r\nunified_exec=true\r\n",
        )
        .unwrap();
        write_feature(&root, "apps", None).unwrap();
        let (original, mut document) = load_for_edit(&root).unwrap();
        assert!(original.contains("# important\r\n"));
        assert!(original.contains("# local\r\n"));
        assert!(original.contains("unified_exec=true\r\n"));
        document["model"] = value("model");
        fs::write(&file, "# concurrent").unwrap();
        assert!(persist_global_config_document(&root, &document, &original).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "# concurrent");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn feature_edits_fail_closed_and_retry() {
        let dir = fixture();
        let file = dir.join("config.toml");
        for key in [
            "multi_agent",
            "collab",
            "personality",
            "steer",
            "collaboration_modes",
            "undo",
            "",
        ] {
            assert!(write_feature(&dir, key, Some(true)).is_err());
            assert!(!file.exists());
        }
        for contents in [
            "secret='private-value",
            "features=1",
            "[features]\napps='private-value'",
            "[agents]\nmax_threads=1\nmax_concurrent_threads_per_session=2",
        ] {
            fs::write(&file, contents).unwrap();
            let err = write_feature(&dir, "apps", Some(false)).unwrap_err();
            assert!(!err.contains("private-value"));
            assert_eq!(fs::read_to_string(&file).unwrap(), contents);
        }
        let original = "[features]\napps=false";
        fs::write(&file, original).unwrap();
        let previous = fs::metadata(&file).unwrap().permissions();
        let mut readonly = previous.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&file, readonly).unwrap();
        write_feature(&dir, "apps", Some(false)).unwrap();
        assert!(write_feature(&dir, "apps", Some(true))
            .unwrap_err()
            .contains("write"));
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        fs::set_permissions(&file, previous).unwrap();
        write_feature(&dir, "apps", Some(true)).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "[features]\napps=true");
        fs::remove_dir_all(dir).unwrap();
    }
}
