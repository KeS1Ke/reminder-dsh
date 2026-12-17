pub mod matcher;

#[cfg(windows)]
pub mod icon;
#[cfg(windows)]
pub mod overlay;
#[cfg(windows)]
pub mod window;

use crate::taskbar::matcher::{drain_control_queue, DrainEvent};

pub fn run_drain_self_test() -> Result<(), String> {
    let cases = [
        (
            "queued sets",
            vec![DrainEvent::Set(2), DrainEvent::Set(4), DrainEvent::Eof],
            4,
            true,
        ),
        (
            "set then stop",
            vec![DrainEvent::Set(3), DrainEvent::Stop, DrainEvent::Eof],
            3,
            true,
        ),
        (
            "stop first",
            vec![DrainEvent::Stop, DrainEvent::Set(9), DrainEvent::Eof],
            1,
            true,
        ),
    ];

    for (label, events, expected_count, expected_stop) in cases {
        let mut count = 1;
        let stop = drain_control_queue(events, &mut count)?;
        if stop != expected_stop || count != expected_count {
            return Err(format!("{label} stop={stop} count={count}"));
        }
    }
    Ok(())
}

#[cfg(windows)]
pub fn run_validate_taskbar() -> Result<(), String> {
    use crate::taskbar::icon::GdiplusGuard;
    use crate::taskbar::overlay::{destroy_hicon, TaskbarListHandle};
    use crate::win32::ComGuard;

    let _com = ComGuard::new_mta()?;
    let _gdip = GdiplusGuard::start()?;
    let _list = TaskbarListHandle::create_and_init()?;
    let icon = icon::render_badge_icon(1)?;
    destroy_hicon(icon);
    Ok(())
}

#[cfg(not(windows))]
pub fn run_validate_taskbar() -> Result<(), String> {
    Err("validate-taskbar is only supported on Windows.".to_string())
}

#[cfg(windows)]
fn read_start<R: std::io::Read>(
    source: R,
) -> Result<(crate::protocol::BadgeStart, std::io::BufReader<R>), String> {
    let mut reader = std::io::BufReader::new(source);
    let line =
        match crate::protocol::read_line_capped(&mut reader, crate::protocol::MAX_STDIN_LINE_BYTES)
        {
            Ok(Some(Ok(line))) => line,
            Ok(Some(Err(()))) => {
                return Err("Initial badge payload exceeds the size limit".to_string())
            }
            Ok(None) => return Err("Missing initial badge payload".to_string()),
            Err(e) => return Err(format!("Failed to read initial payload: {e}")),
        };
    let payload =
        serde_json::from_str(line.trim()).map_err(|e| format!("Invalid badge payload: {e}"))?;
    Ok((payload, reader))
}

#[cfg(all(windows, test))]
#[test]
fn startup_keeps_prefetched_badge_commands() {
    use crate::protocol::{read_line_capped, MAX_STDIN_LINE_BYTES};
    let data = b"{\"hostPid\":1,\"count\":1,\"maxMinutes\":1}\n{\"type\":\"set\",\"count\":2}\n{\"type\":\"stop\"}\n";
    let (start, mut reader) = read_start(&data[..]).unwrap();
    assert_eq!(start.count, 1);
    for expected in [r#"{"type":"set","count":2}"#, r#"{"type":"stop"}"#] {
        assert_eq!(
            read_line_capped(&mut reader, MAX_STDIN_LINE_BYTES)
                .unwrap()
                .unwrap()
                .unwrap(),
            expected
        );
    }
}

#[cfg(windows)]
pub fn run_taskbar_badge() -> Result<(), String> {
    use std::io;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use crate::protocol::{read_line_capped, BadgeControl, MAX_STDIN_LINE_BYTES};
    use crate::taskbar::icon::GdiplusGuard;
    use crate::taskbar::matcher::split_foreground_target;
    use crate::taskbar::overlay::{BadgeOverlayState, TaskbarListHandle};
    use crate::taskbar::window::{
        collect_owner_pids, find_target_windows, get_foreground_window, is_same_window,
    };
    use crate::win32::ComGuard;

    let _com = ComGuard::new_mta()?;
    let _gdip = GdiplusGuard::start()?;
    let list = TaskbarListHandle::create_and_init()?;

    let (line_tx, line_rx) = mpsc::channel::<DrainEvent>();
    let (payload, stdin_reader) = read_start(io::stdin())?;
    let mut count = payload.count;
    if !(1..=999).contains(&count) {
        return Err("Invalid badge count".to_string());
    }
    if !(1.0..=1440.0).contains(&payload.max_minutes) {
        return Err("Invalid badge lifetime".to_string());
    }

    // Spawn the non-blocking control reader before collecting owner PIDs so updates arriving during
    // startup are queued and drained before the first paint.
    let _reader_thread = std::thread::spawn(move || {
        // Keep any set/stop commands already buffered alongside the first line.
        let mut reader = stdin_reader;
        loop {
            match read_line_capped(&mut reader, MAX_STDIN_LINE_BYTES) {
                Ok(Some(Ok(text))) => {
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<BadgeControl>(trimmed) {
                        Ok(BadgeControl::Stop) => {
                            let _ = line_tx.send(DrainEvent::Stop);
                            return;
                        }
                        Ok(BadgeControl::Set { count }) => {
                            if line_tx.send(DrainEvent::Set(count)).is_err() {
                                return;
                            }
                        }
                        Err(err) => {
                            // No stdout protocol exists for badge control;
                            // surface it on stderr instead of silently
                            // swallowing an unknown/malformed command.
                            eprintln!("Invalid badge control command: {err}");
                        }
                    }
                }
                Ok(Some(Err(()))) => {
                    eprintln!("Badge control command exceeds the size limit and was discarded");
                }
                Ok(None) | Err(_) => break,
            }
        }
        let _ = line_tx.send(DrainEvent::Eof);
    });

    let owners = collect_owner_pids(payload.host_pid);
    let mut queued = Vec::new();
    while let Ok(ev) = line_rx.try_recv() {
        queued.push(ev);
    }
    if drain_control_queue(queued, &mut count)? {
        return Ok(());
    }

    let targets = find_target_windows(&payload.window_title, &owners)?;
    // A window the user is already looking at needs no unread badge, but
    // other (background) windows keep theirs.
    let fg = get_foreground_window();
    let (_foreground, targets) = split_foreground_target(targets, |t| t.hwnd == fg);
    if targets.is_empty() {
        return Ok(());
    }

    let mut overlay = BadgeOverlayState::new(list);
    overlay.targets = targets;
    overlay.show_badge(count)?;

    let until = Instant::now() + Duration::from_secs_f64(payload.max_minutes * 60.0);
    while !overlay.targets.is_empty() && Instant::now() < until {
        // Clear only the window that came to the foreground; background
        // windows keep the badge until they are viewed or expire.
        let fg = get_foreground_window();
        let targets = std::mem::take(&mut overlay.targets);
        let (foreground, background) = split_foreground_target(targets, |t| t.hwnd == fg);
        overlay.targets = background;
        for target in foreground {
            overlay.clear_target(target);
        }
        overlay.targets.retain(|&target| is_same_window(target));
        if overlay.targets.is_empty() {
            break;
        }

        let prev_count = count;
        let mut batch = Vec::new();
        while let Ok(ev) = line_rx.try_recv() {
            batch.push(ev);
        }
        if drain_control_queue(batch, &mut count)? {
            break;
        }
        if count != prev_count {
            if let Err(err) = overlay.show_badge(count) {
                eprintln!("Taskbar badge update failed: {err}");
                if overlay.targets.is_empty() {
                    break;
                }
            }
        }

        // Wait up to 150ms for the next control message so `stop` reacts immediately instead of
        // polling strictly every 150ms.
        match line_rx.recv_timeout(Duration::from_millis(150)) {
            Ok(ev) => {
                let prev = count;
                if drain_control_queue(std::iter::once(ev), &mut count)? {
                    break;
                }
                if count != prev {
                    if let Err(err) = overlay.show_badge(count) {
                        eprintln!("Taskbar badge update failed: {err}");
                        if overlay.targets.is_empty() {
                            break;
                        }
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    Ok(())
}

#[cfg(not(windows))]
pub fn run_taskbar_badge() -> Result<(), String> {
    Err("taskbar-badge is only supported on Windows.".to_string())
}
