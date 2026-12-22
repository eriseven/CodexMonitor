use std::path::PathBuf;

use crate::shared::config_toml_core;

pub(crate) fn write_feature_enabled(
    feature_key: &str,
    enabled: Option<bool>,
) -> Result<(), String> {
    let root = resolve_default_codex_home().ok_or("Unable to resolve CODEX_HOME")?;
    config_toml_core::write_feature(&root, feature_key, enabled)
}

pub(crate) fn config_toml_path() -> Option<PathBuf> {
    resolve_default_codex_home().map(|home| home.join("config.toml"))
}

pub(crate) fn read_config_model(codex_home: Option<PathBuf>) -> Result<Option<String>, String> {
    let root = codex_home.or_else(resolve_default_codex_home);
    let Some(root) = root else {
        return Err("Unable to resolve CODEX_HOME".to_string());
    };
    let (_, document) = config_toml_core::load_global_config_document(&root)?;
    Ok(config_toml_core::read_top_level_string(&document, "model"))
}

fn resolve_default_codex_home() -> Option<PathBuf> {
    crate::codex::home::resolve_default_codex_home()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn model_lookup_leaves_supported_and_unknown_personalities_untouched() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        for personality in ["friendly", "pragmatic", "unknown"] {
            let original = format!("model='custom'\npersonality='{personality}'\n");
            fs::write(root.join("config.toml"), &original).unwrap();
            assert_eq!(
                read_config_model(Some(root.clone())).unwrap().as_deref(),
                Some("custom")
            );
            assert_eq!(
                fs::read_to_string(root.join("config.toml")).unwrap(),
                original
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn feature_edit_preserves_personality_spelling() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        for spelling in ["Friendly", "PRAGMATIC", "unknown"] {
            let original = format!("personality='{spelling}' # preserve\n");
            fs::write(root.join("config.toml"), &original).unwrap();
            config_toml_core::write_feature(&root, "apps", Some(false)).unwrap();
            assert!(fs::read_to_string(root.join("config.toml"))
                .unwrap()
                .starts_with(&original));
        }
        fs::remove_dir_all(root).unwrap();
    }
}
