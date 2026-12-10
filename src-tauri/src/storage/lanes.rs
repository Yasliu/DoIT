//! Board lanes: the six presets, the lanes the user makes (kept in settings by the app), and any lane
//! a note names that the list doesn't know yet. A note's `lane:` holds a lane's stable id, read
//! trimmed and in lower case; text notes and notes with no lane are in To do. The same rules live in
//! `src/lib/boardLanes.ts`; change both together.

use std::collections::BTreeSet;

use crate::models::{NoteItem, SavedLane};

/// The presets in Board order, with whether each starts on the Board.
pub const PRESETS: [(&str, &str, bool); 6] = [
    ("todo", "To do", true),
    ("doing", "Doing", true),
    ("done", "Done", true),
    ("later", "Later", false),
    ("waiting", "Waiting", false),
    ("reference", "Reference", false),
];

/// The longest lane id a write accepts, in characters.
const ID_MAX: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct Lane {
    pub id: String,
    pub name: String,
    pub on_board: bool,
}

/// A written `lane:` value as an id: trimmed and lower case; None for empty or To do.
pub fn normalize_id(raw: &str) -> Option<String> {
    let id = raw.trim().to_lowercase();
    if id.is_empty() || id == "todo" {
        None
    } else {
        Some(id)
    }
}

/// The lane a note sits in, as the Board places it.
pub fn lane_of(note: &NoteItem) -> String {
    if note.file_extension() == "txt" {
        return "todo".to_string();
    }
    note.lane.as_deref().and_then(normalize_id).unwrap_or_else(|| "todo".to_string())
}

/// A name for a lane known only by its id: `on-hold` -> "On hold".
pub fn name_from_id(id: &str) -> String {
    let words = id.split(['-', '_']).flat_map(str::split_whitespace).collect::<Vec<_>>().join(" ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => id.to_string(),
    }
}

/// Whether `id` can be written as a lane: no quotes or control characters, and not too long.
pub fn is_writable_id(id: &str) -> bool {
    id.chars().count() <= ID_MAX && !id.chars().any(|c| c == '"' || c.is_control())
}

/// Every lane in Board order: the presets, the saved custom lanes, then lanes found on notes.
pub fn resolve<'a>(saved: Option<&[SavedLane]>, notes: impl IntoIterator<Item = &'a NoteItem>) -> Vec<Lane> {
    let saved = saved.unwrap_or_default();
    let saved_lane = |id: &str| saved.iter().find(|l| normalize_id(&l.id).as_deref().unwrap_or("todo") == id);
    let mut lanes: Vec<Lane> = PRESETS
        .iter()
        .map(|(id, name, shown)| Lane {
            id: id.to_string(),
            name: name.to_string(),
            on_board: *id == "todo" || saved_lane(id).map(|l| l.shown).unwrap_or(*shown),
        })
        .collect();
    for l in saved {
        let id = normalize_id(&l.id).unwrap_or_else(|| "todo".to_string());
        if lanes.iter().any(|known| known.id == id) {
            continue;
        }
        let name = l.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
        lanes.push(Lane { name: name.unwrap_or_else(|| name_from_id(&id)), id, on_board: l.shown });
    }
    let found: BTreeSet<String> = notes
        .into_iter()
        .filter(|n| n.source_path.is_none())
        .map(lane_of)
        .filter(|id| !lanes.iter().any(|l| &l.id == id))
        .collect();
    lanes.extend(found.into_iter().map(|id| Lane { name: name_from_id(&id), id, on_board: false }));
    lanes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(lane: Option<&str>, ext: &str) -> NoteItem {
        let lane_line = lane.map(|l| format!("lane: \"{l}\"\n")).unwrap_or_default();
        NoteItem::from_file(&format!("---\nid: \"n\"\ntitle: \"N\"\n{lane_line}---\n\nbody\n"), "N", ext, 0)
    }

    #[test]
    fn a_note_is_in_its_lane_by_id_ignoring_case_and_text_notes_are_in_to_do() {
        assert_eq!(lane_of(&note(None, "md")), "todo");
        assert_eq!(lane_of(&note(Some(" Doing "), "md")), "doing");
        assert_eq!(lane_of(&note(Some("blocked"), "md")), "blocked");
        assert_eq!(lane_of(&note(Some("done"), "txt")), "todo");
        assert_eq!(name_from_id("on-hold"), "On hold");
    }

    #[test]
    fn lanes_are_the_presets_then_saved_then_found_on_notes() {
        let saved = vec![
            SavedLane { id: "waiting".into(), name: None, shown: true },
            SavedLane { id: "needs-review".into(), name: Some("Needs review".into()), shown: false },
        ];
        let notes = [note(Some("blocked"), "md"), note(Some("Needs-Review"), "md"), note(Some("x"), "txt")];
        let lanes = resolve(Some(&saved), &notes);
        let ids: Vec<_> = lanes.iter().map(|l| (l.id.as_str(), l.name.as_str(), l.on_board)).collect();
        assert_eq!(
            ids,
            [
                ("todo", "To do", true),
                ("doing", "Doing", true),
                ("done", "Done", true),
                ("later", "Later", false),
                ("waiting", "Waiting", true),
                ("reference", "Reference", false),
                ("needs-review", "Needs review", false),
                ("blocked", "Blocked", false),
            ]
        );
    }
}
