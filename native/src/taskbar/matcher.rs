use std::collections::{HashMap, HashSet};

fn is_dash(c: char) -> bool {
    matches!(c, '-' | '\u{2013}' | '\u{2014}')
}

fn has_prefix_boundary(prefix: &str) -> bool {
    if prefix.is_empty() {
        return true;
    }
    let mut chars = prefix.chars().rev();
    let Some(c3) = chars.next() else {
        return false;
    };
    let Some(c2) = chars.next() else {
        return false;
    };
    let Some(c1) = chars.next() else {
        return false;
    };
    c3.is_whitespace() && is_dash(c2) && c1.is_whitespace()
}

fn has_suffix_boundary(suffix: &str) -> bool {
    if suffix.is_empty() {
        return true;
    }
    let mut chars = suffix.chars();
    let Some(c1) = chars.next() else {
        return false;
    };
    let Some(c2) = chars.next() else {
        return false;
    };
    let Some(c3) = chars.next() else {
        return false;
    };
    c1.is_whitespace() && is_dash(c2) && c3.is_whitespace()
}

/// Matches `(?:^|\s[—–-]\s)(?:DeepSeek Harness|DSH(?: Local Build)?)(?:$|\s[-—–]\s)` case-insensitively.
pub fn matches_default_title(name: &str) -> bool {
    let targets = ["deepseek harness", "dsh local build", "dsh"];
    for (idx, _) in name.char_indices() {
        let prefix = &name[..idx];
        if !has_prefix_boundary(prefix) {
            continue;
        }
        let rest = &name[idx..];
        for target in targets {
            let Some(head) = rest.get(..target.len()) else {
                continue;
            };
            if head.eq_ignore_ascii_case(target) {
                let suffix = &rest[target.len()..];
                if has_suffix_boundary(suffix) {
                    return true;
                }
            }
        }
    }
    false
}

pub fn match_window_title(window_title: &str, filter: &str) -> bool {
    if !filter.is_empty() {
        return window_title.to_lowercase().contains(&filter.to_lowercase());
    }
    matches_default_title(window_title)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrainEvent {
    Set(i32),
    Stop,
    Eof,
}

/// Applies already-queued stdin control updates before the first paint or between ticks.
/// Returns `Ok(true)` if the badge should stop, `Ok(false)` otherwise.
pub fn drain_control_queue<I>(events: I, count: &mut i32) -> Result<bool, String>
where
    I: IntoIterator<Item = DrainEvent>,
{
    for ev in events {
        match ev {
            DrainEvent::Eof | DrainEvent::Stop => return Ok(true),
            DrainEvent::Set(next) => {
                if !(1..=999).contains(&next) {
                    return Err("Invalid badge count".to_string());
                }
                *count = next;
            }
        }
    }
    Ok(false)
}

/// Processes that must never count as window owners and beyond which the
/// ancestor walk stops: every app is ultimately a child of the shell, so
/// including e.g. explorer.exe would match unrelated shell windows whose
/// title happens to contain the filter.
const SHELL_PROCESSES: [&str; 12] = [
    "explorer.exe",
    "svchost.exe",
    "services.exe",
    "wininit.exe",
    "winlogon.exe",
    "csrss.exe",
    "smss.exe",
    "conhost.exe",
    // Terminals/shells hosting a dev backend: matching their windows by
    // title would badge the wrong app.
    "windowsterminal.exe",
    "pwsh.exe",
    "powershell.exe",
    "cmd.exe",
];

/// Ancestor pids of `host_pid` (including itself) that may own the target
/// window: the JS host is typically a descendant of the desktop/browser
/// process that owns the window. The walk is depth-capped, cycle-safe, and
/// stops before shell/system processes (see `SHELL_PROCESSES`). A pid with
/// no known exe name is still included (snapshot races), but the walk does
/// not continue past a shell process.
pub fn owner_chain(
    host_pid: u32,
    parents: &HashMap<u32, u32>,
    exe_names: &HashMap<u32, String>,
) -> HashSet<u32> {
    const MAX_DEPTH: usize = 8;
    let mut owners = HashSet::new();
    let mut pid = host_pid;
    for _ in 0..MAX_DEPTH {
        if pid == 0 {
            break;
        }
        if let Some(name) = exe_names.get(&pid) {
            if SHELL_PROCESSES
                .iter()
                .any(|shell| name.eq_ignore_ascii_case(shell))
            {
                break;
            }
        }
        if !owners.insert(pid) {
            break; // cycle in a torn snapshot
        }
        match parents.get(&pid) {
            Some(&ppid) if ppid != pid => pid = ppid,
            _ => break,
        }
    }
    owners
}

/// Split badge targets into (foreground target to clear, background targets
/// to keep). Only the window the user is actually looking at loses its
/// badge; other windows keep theirs.
pub fn split_foreground_target<T>(
    targets: Vec<T>,
    is_foreground: impl Fn(&T) -> bool,
) -> (Vec<T>, Vec<T>) {
    let mut cleared = Vec::new();
    let mut kept = Vec::new();
    for target in targets {
        if is_foreground(&target) {
            cleared.push(target);
        } else {
            kept.push(target);
        }
    }
    (cleared, kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_default_dsh_window_titles() {
        assert!(matches_default_title("DeepSeek Harness"));
        assert!(matches_default_title("deepseek harness"));
        assert!(matches_default_title("DSH"));
        assert!(matches_default_title("DSH Local Build"));
        assert!(matches_default_title("DSH - Google Chrome"));
        assert!(matches_default_title("My Session — DeepSeek Harness"));
        assert!(matches_default_title(
            "Work – DSH Local Build - Microsoft Edge"
        ));
        assert!(!matches_default_title("DSH2 - Notepad"));
        assert!(!matches_default_title("My DSH Window"));
        assert!(!matches_default_title("DSH Helper"));
        assert!(!matches_default_title(""));
    }

    #[test]
    fn custom_filter_matches_case_insensitive_substring() {
        assert!(match_window_title("My Custom 中文 Browser Tab", "中文"));
        assert!(match_window_title("My Custom Tab", "custom"));
        assert!(!match_window_title("Other Window", "custom"));
    }

    #[test]
    fn drain_control_queue_matches_self_tests() {
        let mut count = 1;
        let stop = drain_control_queue(
            [DrainEvent::Set(2), DrainEvent::Set(4), DrainEvent::Eof],
            &mut count,
        )
        .unwrap();
        assert!(stop);
        assert_eq!(count, 4);

        let mut count = 1;
        let stop = drain_control_queue(
            [DrainEvent::Set(3), DrainEvent::Stop, DrainEvent::Eof],
            &mut count,
        )
        .unwrap();
        assert!(stop);
        assert_eq!(count, 3);

        let mut count = 1;
        let stop = drain_control_queue(
            [DrainEvent::Stop, DrainEvent::Set(9), DrainEvent::Eof],
            &mut count,
        )
        .unwrap();
        assert!(stop);
        assert_eq!(count, 1);

        let mut count = 1;
        let stop = drain_control_queue([DrainEvent::Set(5)], &mut count).unwrap();
        assert!(!stop);
        assert_eq!(count, 5);
    }

    #[test]
    fn owner_chain_stops_at_shell_and_cycles() {
        // host(10) -> electron(9) -> explorer(1) -> ...
        let parents: HashMap<u32, u32> = [(10, 9), (9, 1), (1, 0)].into_iter().collect();
        let names: HashMap<u32, String> = [
            (10, "node.exe".to_string()),
            (9, "DeepSeek Harness.exe".to_string()),
            (1, "explorer.exe".to_string()),
        ]
        .into_iter()
        .collect();
        let owners = owner_chain(10, &parents, &names);
        assert_eq!(owners, [10, 9].into_iter().collect());

        // Cycle does not loop forever.
        let parents: HashMap<u32, u32> = [(2, 3), (3, 2)].into_iter().collect();
        assert_eq!(
            owner_chain(2, &parents, &HashMap::new()),
            [2, 3].into_iter().collect()
        );
        assert!(owner_chain(0, &parents, &HashMap::new()).is_empty());
    }

    #[test]
    fn split_foreground_keeps_background_targets() {
        let (cleared, kept) = split_foreground_target(vec![1, 2, 3], |h| *h == 2);
        assert_eq!(cleared, vec![2]);
        assert_eq!(kept, vec![1, 3]);
        let (cleared, kept) = split_foreground_target(vec![1, 2], |h| *h == 9);
        assert!(cleared.is_empty());
        assert_eq!(kept, vec![1, 2]);
    }
}
