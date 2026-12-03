use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::models::UserTemplate;

pub fn templates_dir(storage_dir: &Path) -> PathBuf {
    storage_dir.join(".templates")
}

fn sanitize_template_id(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if (c.is_whitespace() || c == '-' || c == '_') && !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "template".to_string()
    } else {
        trimmed
    }
}

fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
        && !id.contains('\0')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn display_name_from_id(id: &str) -> String {
    id.split('-')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Parses optional first-line `<!-- template: Name -->` metadata so arbitrary names survive round-trips.
fn unwrap_template(raw: &str, fallback_id: &str) -> (String, String) {
    let mut lines = raw.splitn(2, '\n');
    if let Some(first) = lines.next() {
        let trimmed = first.trim();
        if let Some(rest) = trimmed.strip_prefix("<!-- template:") {
            if let Some(name) = rest.strip_suffix("-->") {
                let body = lines.next().unwrap_or("").trim_start_matches('\n').to_string();
                let clean_name = name.trim().to_string();
                if !clean_name.is_empty() {
                    return (clean_name, body);
                }
            }
        }
    }
    (display_name_from_id(fallback_id), raw.to_string())
}

pub fn list_templates(storage_dir: &Path) -> Vec<UserTemplate> {
    let dir = templates_dir(storage_dir);
    if !dir.is_dir() {
        return vec![];
    }
    let mut list = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return list;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(String::from) else {
            continue;
        };
        if !is_valid_id(&id) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let updated_at = fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let (name, content) = unwrap_template(&raw, &id);
        list.push(UserTemplate {
            id,
            name,
            content,
            updated_at,
        });
    }
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

pub fn save_template(
    storage_dir: &Path,
    name: &str,
    content: &str,
) -> Result<UserTemplate, String> {
    let clean_name = name.trim().replace("-->", "");
    if clean_name.is_empty() {
        return Err("Template name cannot be empty.".to_string());
    }
    let dir = templates_dir(storage_dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create templates folder: {e}"))?;

    let id = sanitize_template_id(&clean_name);
    let path = dir.join(format!("{id}.md"));
    let tmp = dir.join(format!("{id}.tmp"));
    let payload = format!("<!-- template: {clean_name} -->\n{content}");

    let mut file = File::create(&tmp).map_err(|e| format!("Cannot create template file: {e}"))?;
    file.write_all(payload.as_bytes()).map_err(|e| e.to_string())?;
    let _ = file.sync_all();
    drop(file);
    fs::rename(&tmp, &path).map_err(|e| format!("Cannot save template: {e}"))?;

    Ok(UserTemplate {
        id,
        name: clean_name,
        content: content.to_string(),
        updated_at: super::trash::now_ms(),
    })
}

pub fn delete_template(storage_dir: &Path, id: &str) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("Invalid template identifier.".to_string());
    }
    let path = templates_dir(storage_dir).join(format!("{id}.md"));
    if path.is_file() {
        fs::remove_file(path).map_err(|e| format!("Cannot delete template: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_lists_and_deletes_user_templates() {
        let dir = std::env::temp_dir().join(format!("doit-tpl-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let saved = save_template(&dir, "Sprint Standup", "- [ ] Yesterday @today\n- [ ] Today").unwrap();
        assert_eq!(saved.id, "sprint-standup");

        let listed = list_templates(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "Sprint Standup");
        assert!(listed[0].content.contains("Yesterday @today"));

        delete_template(&dir, &saved.id).unwrap();
        assert!(list_templates(&dir).is_empty());

        assert!(delete_template(&dir, "../evil").is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
