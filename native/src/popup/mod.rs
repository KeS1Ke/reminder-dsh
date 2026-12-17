pub mod xml;

#[cfg(windows)]
pub mod activator;
#[cfg(windows)]
pub mod identity;
#[cfg(windows)]
pub mod sound;
#[cfg(windows)]
pub mod toast;

#[cfg(windows)]
use std::io::{self, BufReader, BufWriter, Write};
#[cfg(windows)]
use std::sync::{mpsc, Arc, Mutex};

use crate::protocol::ShowToastPayload;
#[cfg(windows)]
use crate::protocol::{read_line_capped, ToastCommand, ToastEvent, MAX_STDIN_LINE_BYTES};
#[cfg(windows)]
use crate::win32::ComGuard;

#[cfg(windows)]
pub fn run_toast_host(assets_dir: Option<String>) -> Result<(), String> {
    let _com = ComGuard::new_mta()?;
    let stdout = Arc::new(Mutex::new(BufWriter::new(io::stdout())));
    let emit: activator::EventSender = {
        let stdout = Arc::clone(&stdout);
        Arc::new(move |event: &ToastEvent| {
            let Ok(line) = serde_json::to_string(event) else {
                return false;
            };
            let Ok(mut out) = stdout.lock() else {
                return false;
            };
            if writeln!(out, "{line}").is_err() {
                return false;
            }
            out.flush().is_ok()
        })
    };

    activator::serve(assets_dir.clone(), Arc::clone(&emit))?;
    let _ = emit(&ToastEvent::ready());

    let (show_tx, show_rx) = mpsc::channel::<ShowToastPayload>();
    let show_emit = Arc::clone(&emit);
    let show_worker = std::thread::spawn(move || {
        let com = ComGuard::new_mta();
        while let Ok(payload) = show_rx.recv() {
            let id = payload.id;
            match com
                .as_ref()
                .map_err(Clone::clone)
                .and_then(|_| toast::show_toast_payload(&payload, assets_dir.as_deref(), true))
            {
                Ok(()) => {
                    let _ = show_emit(&ToastEvent::ShowResult {
                        id,
                        ok: true,
                        error: None,
                    });
                }
                Err(err) => {
                    let _ = show_emit(&ToastEvent::ShowResult {
                        id,
                        ok: false,
                        error: Some(err),
                    });
                }
            }
        }
    });

    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    loop {
        let line = match read_line_capped(&mut reader, MAX_STDIN_LINE_BYTES) {
            Ok(Some(Ok(line))) => line,
            Ok(Some(Err(()))) => {
                let _ = emit(&ToastEvent::Error {
                    id: None,
                    error: format!(
                        "Toast command exceeds {MAX_STDIN_LINE_BYTES} bytes and was discarded"
                    ),
                });
                continue;
            }
            Ok(None) => break,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Distinguish unknown commands (explicit error event) from known
        // commands with malformed fields.
        let parsed_value = serde_json::from_str::<serde_json::Value>(trimmed);
        if let Ok(value) = &parsed_value {
            match value.get("type").and_then(|t| t.as_str()) {
                Some("show" | "reply-keys" | "ack") => {}
                Some(other) => {
                    let _ = emit(&ToastEvent::Error {
                        id: value.get("id").and_then(|x| x.as_u64()),
                        error: format!("Unknown toast command: {other}"),
                    });
                    continue;
                }
                None => {
                    let _ = emit(&ToastEvent::Error {
                        id: value.get("id").and_then(|x| x.as_u64()),
                        error: "Toast command is missing a string \"type\" field".to_string(),
                    });
                    continue;
                }
            }
        }
        match serde_json::from_str::<ToastCommand>(trimmed) {
            // Legacy hosts can still send this command. Windows owns all input handling.
            Ok(ToastCommand::ReplyKeys { .. }) => {}
            Ok(ToastCommand::Ack { id, ok }) => {
                activator::resolve_ack(id, ok);
            }
            Ok(ToastCommand::Show(mut payload)) => {
                let id = payload.id;
                payload.sanitize();
                if let Err(err) = payload.validate_limits() {
                    let _ = emit(&ToastEvent::ShowResult {
                        id,
                        ok: false,
                        error: Some(err),
                    });
                    continue;
                }
                if show_tx.send(payload).is_err() {
                    let _ = emit(&ToastEvent::ShowResult {
                        id,
                        ok: false,
                        error: Some("Toast worker unavailable".to_string()),
                    });
                }
            }
            Err(err) => {
                // Only a malformed *show* may answer with ShowResult: ack and
                // reply-keys ids live in a different namespace, and a
                // ShowResult for their id would kill an in-flight show.
                let value = parsed_value.as_ref().ok();
                let is_show =
                    value.and_then(|v| v.get("type").and_then(|t| t.as_str())) == Some("show");
                let id = value.and_then(|v| v.get("id").and_then(|x| x.as_u64()));
                match (is_show, id) {
                    (true, Some(id)) => {
                        let _ = emit(&ToastEvent::ShowResult {
                            id,
                            ok: false,
                            error: Some(format!("Invalid toast command: {err}")),
                        });
                    }
                    _ => {
                        let _ = emit(&ToastEvent::Error {
                            id,
                            error: format!("Invalid toast command: {err}"),
                        });
                    }
                }
            }
        }
    }

    drop(show_tx);
    let _ = show_worker.join();
    activator::shutdown();
    Ok(())
}

#[cfg(not(windows))]
pub fn run_toast_host(_assets_dir: Option<String>) -> Result<(), String> {
    Err("toast-host is only supported on Windows.".to_string())
}

/// Read the validate payload as bytes and enforce the size cap before
/// UTF-8 decoding, so an over-limit payload reports the limit instead of
/// a spurious invalid-UTF-8 error from a split multi-byte character.
fn read_validate_payload() -> Result<ShowToastPayload, String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::io::stdin()
        .take((crate::protocol::MAX_STDIN_LINE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read stdin: {e}"))?;
    if bytes.len() > crate::protocol::MAX_STDIN_LINE_BYTES {
        return Err("Toast payload exceeds the size limit".to_string());
    }
    let input = String::from_utf8(bytes)
        .map_err(|e| format!("Failed to read stdin: invalid UTF-8 ({e})"))?;
    let mut payload: ShowToastPayload =
        serde_json::from_str(input.trim()).map_err(|e| format!("Invalid JSON payload: {e}"))?;
    payload.sanitize();
    payload.validate_limits()?;
    Ok(payload)
}

#[cfg(windows)]
pub fn run_validate_toast(assets_dir: Option<String>) -> Result<(), String> {
    let _com = ComGuard::new_mta()?;
    let payload = read_validate_payload()?;
    let (_app_id, _assets, doc) = toast::build_toast_document(&payload, assets_dir.as_deref())?;
    let xml = doc
        .GetXml()
        .map_err(|e| format!("XmlDocument::GetXml failed: {e}"))?
        .to_string();
    println!("{xml}");
    Ok(())
}

#[cfg(not(windows))]
pub fn run_validate_toast(assets_dir: Option<String>) -> Result<(), String> {
    let payload = read_validate_payload()?;
    let _ = xml::validate_app_id(payload.app_id.as_deref()).map_err(str::to_string)?;
    let icon = assets_dir
        .or(payload.assets_dir)
        .map(|d| format!("{d}/deepseek-harness.png"))
        .unwrap_or_else(|| "assets/deepseek-harness.png".to_string());
    let approval_vec: Vec<xml::ToastButtonSpec<'_>> = payload
        .approval
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|b| xml::ToastButtonSpec {
            label: b.label.as_str(),
            argument: b.argument.as_str(),
        })
        .collect();
    let out = xml::build_toast_xml(&xml::ToastXmlSpec {
        title: &payload.title,
        message: &payload.message,
        open: payload.open.as_deref(),
        desktop_present: false,
        icon_path: &icon,
        reply: payload.reply.as_deref(),
        reply_placeholder: payload.reply_placeholder.as_deref(),
        reply_label: payload.reply_label.as_deref(),
        approval: &approval_vec,
        has_sound: payload.sound.as_deref().is_some_and(|s| !s.is_empty())
            || payload
                .fallback_sound
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
    });
    println!("{out}");
    Ok(())
}

#[cfg(windows)]
pub fn run_cleanup(all: bool) -> Result<(), String> {
    identity::cleanup_toast_identity(all)
}

#[cfg(not(windows))]
pub fn run_cleanup(_all: bool) -> Result<(), String> {
    Err("--cleanup is only supported on Windows.".to_string())
}
