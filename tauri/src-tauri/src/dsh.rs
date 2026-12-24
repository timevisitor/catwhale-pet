//! External DSH Desktop/CLI logs. The polling thread owns this cache; neither
//! paths nor JSON payloads cross the boundary into Dock sessions.
use super::{STALE_WAITING_MS, STALE_WORKING_MS};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const TAIL: usize = 512 * 1024;
const FRAME_LIMIT: usize = 2 * 1024 * 1024;
const DECODE_LIMIT: usize = 4 * 1024 * 1024;
const MAGIC: &[u8] = b"\x28\xb5\x2f\xfd";
const LOG_NAMES: [&str; 4] = [
    "session.jsonl",
    "session.v4.jsonl",
    "session.jsonl.zstd",
    "session.v4.jsonl.zstd",
];

fn canonical(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.replace('/', "\\").to_lowercase()
    } else {
        text.into_owned()
    }
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true; // Also reject junctions and other reparse points.
        }
    }
    meta.file_type().is_symlink()
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !linked(&meta))
}

pub(super) fn roots() -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    [
        ("APPDATA", "dsh-desktop/harness/sessions"),
        ("USERPROFILE", ".dsh/sessions"),
        ("DSH_HOME", "sessions"),
    ]
    .into_iter()
    .filter_map(|(key, suffix)| {
        let path = PathBuf::from(std::env::var_os(key)?).join(suffix);
        if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
            return None;
        }
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))) {
            return None;
        }
        let path: PathBuf = path.components().collect();
        let mut current = PathBuf::new();
        if !seen.insert(canonical(&path)) { return None; }
        for part in path.components() {
            current.push(part);
            if current.is_absolute() && !directory(&current) { return None; }
        }
        Some(path)
    })
    .collect()
}

fn external(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if let Some(id) = name.strip_prefix("session-") {
        return !id.is_empty() && !id.starts_with("pet-");
    }
    // Desktop also writes <workspace>/<bare UUID>/session... .
    name.len() == 36
        && name.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

struct Candidate {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
    at: u64,
}

fn candidates(root: &Path, now: u64, max_age: u64, out: &mut Vec<Candidate>) {
    let Ok(workspaces) = fs::read_dir(root) else {
        return;
    };
    let mut remaining = 4096;
    for ws in workspaces.take(512).flatten() {
        if !directory(&ws.path()) {
            continue;
        }
        let Ok(sessions) = fs::read_dir(ws.path()) else {
            continue;
        };
        for entry in sessions.take(remaining) {
            remaining -= 1;
            let Ok(entry) = entry else { continue };
            if !external(&entry.file_name().to_string_lossy()) || !directory(&entry.path()) {
                continue;
            }
            let Ok(files) = fs::read_dir(entry.path()) else {
                continue;
            };
            for file in files.take(128).flatten() {
                if !LOG_NAMES.contains(&file.file_name().to_string_lossy().as_ref()) {
                    continue;
                }
                let Ok(meta) = file.metadata() else { continue };
                if !meta.is_file() || linked(&meta) || meta.len() == 0 {
                    continue;
                }
                let Ok(modified) = meta.modified() else {
                    continue;
                };
                let Ok(stamp) = modified.duration_since(UNIX_EPOCH) else {
                    continue;
                };
                let at = stamp.as_millis() as u64;
                if at <= now.saturating_add(5000) && now.saturating_sub(at) <= max_age {
                    out.push(Candidate {
                        path: file.path(),
                        modified,
                        size: meta.len(),
                        at,
                    });
                }
            }
        }
        if remaining == 0 {
            break;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Signal {
    state: &'static str,
    at: u64,
}

impl Signal {
    fn live(self, now: u64, done_ms: u64) -> bool {
        let ttl = match self.state {
            "waiting_user" => STALE_WAITING_MS,
            "working" => STALE_WORKING_MS,
            "done" | "error" => done_ms,
            _ => return false,
        };
        self.at <= now.saturating_add(5000) && now.saturating_sub(self.at) <= ttl
    }
}

// Deserialize only the envelope, never materialize messages or tool arguments.
#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    time: Option<u64>,
}

fn end_state(line: &[u8]) -> &'static str {
    #[derive(Deserialize)]
    struct End {
        data: Data,
    }
    #[derive(Deserialize)]
    struct Data {
        reason: Reason,
    }
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Reason {
        Object { kind: String },
        Text(String),
    }
    let Ok(end) = serde_json::from_slice::<End>(line) else {
        return "idle";
    };
    let (Reason::Object { kind } | Reason::Text(kind)) = end.data.reason;
    match kind.as_str() {
        "completed" => "done",
        "error" | "failed" => "error",
        _ => "idle", // An abort, interruption or unknown end cancels older states.
    }
}

fn newest(bytes: &[u8], mtime: u64, damaged: &mut bool) -> Option<Signal> {
    let mut lines = bytes.rsplit(|b| *b == b'\n');
    // DSH appends newline-terminated records. A partial suffix must never
    // revive an earlier successful turn while a new record is being written.
    if lines.next().is_some_and(|s| !s.is_empty()) {
        *damaged = true;
    }
    for line in lines.by_ref().take(512) {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let Ok(event) = serde_json::from_slice::<Event<'_>>(line) else {
            *damaged = true;
            continue;
        };
        let state = match event.kind {
            "turn/start" | "step/start" | "tool/call" | "tool/result" | "assistant/chunk"
            | "assistant/message" | "approval/decided" => "working",
            "approval/asked" => "waiting_user",
            "turn/end" => end_state(line),
            _ => continue,
        };
        let state = if *damaged && state == "done" {
            "idle"
        } else {
            state
        };
        return Some(Signal {
            state,
            at: event.time.unwrap_or(mtime),
        });
    }
    if lines.next().is_some() {
        *damaged = true;
    }
    None
}

fn compressed(raw: &[u8], at: u64) -> Option<Signal> {
    let mut end = raw.len();
    let mut budget = DECODE_LIMIT;
    let mut damaged = false;
    let mut decoder = zstd::bulk::Decompressor::new().ok()?;
    for _ in 0..32 {
        if budget == 0 {
            break;
        }
        let start = raw[..end].windows(MAGIC.len()).rposition(|w| w == MAGIC)?;
        let frame = &raw[start..end];
        end = start;
        // A frame may contain several JSONL rows. Never decode a truncated
        // frame or allocate according to an untrusted frame content size.
        let Ok(size) = zstd::zstd_safe::find_frame_compressed_size(frame) else {
            damaged = true;
            continue;
        };
        damaged |= size != frame.len();
        let limit = budget.min(FRAME_LIMIT);
        match decoder.decompress(&frame[..size], limit) {
            Ok(bytes) => {
                budget -= bytes.len();
                if let Some(signal) = newest(&bytes, at, &mut damaged) {
                    return Some(signal);
                }
            }
            Err(_) => {
                budget -= limit;
                damaged = true;
            }
        }
    }
    None
}

fn read(candidate: &Candidate) -> std::io::Result<Option<Signal>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let mut file = options.open(&candidate.path)?;
    let meta = file.metadata()?;
    if linked(&meta)
        || !meta.is_file()
        || meta.len() != candidate.size
        || meta.modified()? != candidate.modified
    {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let offset = candidate.size.saturating_sub(TAIL as u64);
    file.seek(SeekFrom::Start(offset))?;
    let mut raw = vec![0; (candidate.size - offset) as usize];
    file.read_exact(&mut raw)?;
    if candidate.path.extension().is_some_and(|ext| ext == "zstd") {
        Ok(compressed(&raw, candidate.at))
    } else {
        let start = if offset == 0 {
            0
        } else {
            raw.iter()
                .position(|b| *b == b'\n')
                .map_or(raw.len(), |i| i + 1)
        };
        Ok(newest(&raw[start..], candidate.at, &mut false))
    }
}

pub(super) struct Row {
    pub id: String,
    pub state: &'static str,
    pub at: u64,
}

#[derive(Default)]
pub(super) struct Scanner {
    cache: HashMap<PathBuf, (SystemTime, u64, Option<Signal>)>,
}

impl Scanner {
    pub(super) fn scan(&mut self, dirs: &[PathBuf], now: u64, done_ms: u64) -> Vec<Row> {
        let mut files = Vec::new();
        for root in dirs {
            candidates(
                root,
                now,
                done_ms.max(STALE_WAITING_MS).max(STALE_WORKING_MS),
                &mut files,
            );
        }
        files.sort_by_key(|f| std::cmp::Reverse(f.modified));
        let mut seen = HashSet::new();
        let mut next = HashMap::new();
        let mut rows = Vec::new();
        for file in files.into_iter().take(16) {
            let Some(dir) = file.path.parent() else {
                continue;
            };
            let id = format!("{:x}", Sha256::digest(canonical(dir).as_bytes()))[..16].to_owned();
            if !seen.insert(id.clone()) {
                continue;
            }
            let signal = match self.cache.get(&file.path) {
                Some(&(mtime, size, value)) if (mtime, size) == (file.modified, file.size) => value,
                _ => match read(&file) {
                    Ok(signal) => signal,
                    Err(_) => continue, // Retry transient sharing violations next poll.
                },
            };
            next.insert(file.path, (file.modified, file.size, signal));
            if let Some(Signal { state, at }) = signal.filter(|s| s.live(now, done_ms)) {
                rows.push(Row { id, state, at });
            }
        }
        self.cache = next;
        rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(data: &str) -> Vec<u8> {
        zstd::bulk::compress(data.as_bytes(), 1).unwrap()
    }

    fn end(kind: &str) -> String {
        format!("{{\"type\":\"turn/end\",\"data\":{{\"turn\":1,\"reason\":{{\"kind\":\"{kind}\"}}}}}}\n")
    }

    #[test]
    fn accepts_only_external_session_names() {
        assert!(external("session-abc"));
        assert!(external("01234567-89ab-cdef-0123-456789abcdef"));
        for name in [
            "session-",
            "pet-123",
            "session-PET-test",
            "other",
            "not-a-uuid",
        ] {
            assert!(!external(name));
        }
    }

    #[test]
    fn newest_event_in_concatenated_multiline_frames() {
        let mut raw = frame("{\"type\":\"session\"}\n{\"type\":\"turn/start\"}\n");
        assert_eq!(compressed(&raw, 1).unwrap().state, "working");
        raw.extend(frame("{\"type\":\"tool/call\",\"data\":{\"arguments\":{\"private\":1}}}\n{\"type\":\"approval/asked\"}\n"));
        raw.extend(frame("{\"type\":\"session/title\"}\n"));
        assert_eq!(compressed(&raw, 2).unwrap().state, "waiting_user");
        raw.extend(frame("{\"type\":\"approval/decided\"}\n"));
        assert_eq!(compressed(&raw, 3).unwrap().state, "working");
        raw.extend(frame(&end("completed")));
        assert_eq!(compressed(&raw, 4).unwrap().state, "done");
        raw.extend(frame(&end("error")));
        assert_eq!(compressed(&raw, 5).unwrap().state, "error");
    }

    #[test]
    fn interrupted_unknown_and_title_only_are_not_success() {
        assert_eq!(
            compressed(&frame("{\"type\":\"session/title\"}\n"), 1),
            None
        );
        for kind in ["aborted", "interrupted", "unknown"] {
            let bytes = end("completed") + &end(kind);
            assert!(!newest(bytes.as_bytes(), 1, &mut false)
                .unwrap()
                .live(1, 5000));
        }
    }

    #[test]
    fn corrupt_suffix_and_oversized_frame_cannot_replay_success() {
        let done = frame(&end("completed"));
        let short = &done[..done.len() - 1];
        assert!(compressed(short, 1).is_none());
        for bad in [short, b"garbage".as_slice(), MAGIC] {
            let mut raw = done.clone();
            raw.extend_from_slice(bad);
            assert!(!compressed(&raw, 1).is_some_and(|s| s.state == "done"));
            raw.extend(frame("{\"type\":\"step/start\"}\n"));
            assert_eq!(compressed(&raw, 1).unwrap().state, "working");
        }
        let oversized = frame(&(" ".repeat(FRAME_LIMIT) + &end("completed")));
        assert!(compressed(&oversized, 1).is_none());
        let partial = end("completed") + "{\"type\":\"turn/start\"";
        assert!(!newest(partial.as_bytes(), 1, &mut false)
            .unwrap()
            .live(1, 5000));
    }

    #[test]
    fn event_time_beats_recent_title_and_mtime() {
        let bytes = b"{\"type\":\"turn/start\",\"time\":1}\n{\"type\":\"session/title\"}\n";
        let now = STALE_WORKING_MS + 2;
        let signal = newest(bytes, now, &mut false).unwrap();
        assert_eq!(signal.at, 1);
        assert!(!signal.live(now, 5000));
        assert!(Signal {
            state: "waiting_user",
            at: 1
        }
        .live(now, 5000));
        assert!(!Signal {
            state: "done",
            at: 1
        }
        .live(5002, 5000));
    }

    #[test]
    fn http_snapshot_hides_private_fields_without_changing_local_view() {
        let local = serde_json::json!({
            "sessions": [{"agent":"dsh", "source":"log", "state":"working", "lastAgent":"SECRET", "lastUser":"SECRET", "cwd":"SECRET", "tool":"SECRET", "title":"SECRET"}, {"agent":"generic", "title":"unchanged"}],
            "channels": [{"id":"dsh", "paths":["SECRET"]}]
        });
        let public = super::super::public_snapshot(local.clone());
        assert!(!public.to_string().contains("SECRET"));
        assert_eq!(public["sessions"][0]["state"], "working");
        assert_eq!(public["sessions"][1]["title"], "unchanged");
        assert_eq!(local["sessions"][0]["lastUser"], "SECRET");
    }
}
