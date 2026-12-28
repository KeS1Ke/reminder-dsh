use std::io::{self, BufRead};

use serde::{Deserialize, Serialize};

/// Wire protocol version reported in the `ready` event. Bump only on a
/// breaking change; additive fields keep version 1.
pub const PROTOCOL_VERSION: u32 = 1;

/// Hard cap on one stdin JSON line. Toast payloads are truncated far below
/// this (see `sanitize_show_payload`); the cap only stops a broken/hostile
/// peer from making the helper buffer an unbounded line.
pub const MAX_STDIN_LINE_BYTES: usize = 64 * 1024;
pub const MAX_TITLE_CHARS: usize = 256;
pub const MAX_MESSAGE_CHARS: usize = 1024;
pub const MAX_LABEL_CHARS: usize = 128;
pub const MAX_ARGUMENT_CHARS: usize = 512;
pub const MAX_PATH_CHARS: usize = 1024;
pub const MAX_APPROVAL_BUTTONS: usize = 4;

/// Collapse line breaks (and surrounding whitespace) into single spaces and
/// trim edges so manual newlines cannot consume the toast title's line budget.
pub fn normalize_title(input: &str) -> String {
    let trimmed = input.trim();
    if !trimmed.contains(['\r', '\n']) {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut chars = trimmed.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch.is_whitespace() {
            let mut ws = String::new();
            ws.push(ch);
            let mut has_newline = matches!(ch, '\r' | '\n');
            while let Some(&next) = chars.peek() {
                if !next.is_whitespace() {
                    break;
                }
                if matches!(next, '\r' | '\n') {
                    has_newline = true;
                }
                ws.push(next);
                chars.next();
            }
            if has_newline {
                out.push(' ');
            } else {
                out.push_str(&ws);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Truncate to at most `max_chars` Unicode scalar values, appending an
/// ellipsis (counted in the budget) when anything was cut.
pub fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    let mut out: String = input.chars().take(max_chars - 1).collect();
    out.push('\u{2026}');
    out
}

/// Read one line with a byte cap. Returns `Ok(None)` at EOF,
/// `Ok(Some(Err(())))` when the line exceeded `max_bytes` (the remainder of
/// the line is consumed and discarded so the next read starts cleanly), and
/// `Ok(Some(Ok(line)))` otherwise (without the trailing newline).
pub fn read_line_capped<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> io::Result<Option<Result<String, ()>>> {
    let mut buf: Vec<u8> = Vec::new();
    let mut too_long = false;
    loop {
        // Retry interrupted reads instead of tearing down the host loop.
        let chunk = match reader.fill_buf() {
            Ok(chunk) => chunk,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if chunk.is_empty() {
            if buf.is_empty() && !too_long {
                return Ok(None);
            }
            break;
        }
        let (take, done) = match chunk.iter().position(|&b| b == b'\n') {
            Some(pos) => (pos + 1, true),
            None => (chunk.len(), false),
        };
        if !too_long {
            // +1 tolerates the newline itself at exactly the cap.
            if buf.len() + take > max_bytes + 1 {
                too_long = true;
                buf.clear();
                buf.shrink_to_fit();
            } else {
                buf.extend_from_slice(&chunk[..take]);
            }
        }
        reader.consume(take);
        if done {
            break;
        }
    }
    if too_long {
        return Ok(Some(Err(())));
    }
    let mut line = String::from_utf8_lossy(&buf).into_owned();
    while line.ends_with('\n') || line.ends_with('\r') {
        line.pop();
    }
    Ok(Some(Ok(line)))
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalButton {
    pub label: String,
    pub argument: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ShowToastPayload {
    pub id: u64,
    pub title: String,
    pub message: String,
    pub app_id: Option<String>,
    pub open: Option<String>,
    pub reply: Option<String>,
    pub reply_placeholder: Option<String>,
    pub reply_label: Option<String>,
    pub approval: Option<Vec<ApprovalButton>>,
    pub sound: Option<String>,
    /// Played by the helper itself when `sound` fails to play.
    pub fallback_sound: Option<String>,
    pub assets_dir: Option<String>,
}

impl ShowToastPayload {
    /// Truncate display text to the protocol caps. Route arguments are not
    /// truncated (that would silently corrupt routing); oversized arguments
    /// are rejected by `validate_limits` instead.
    pub fn sanitize(&mut self) {
        self.title = truncate_chars(&normalize_title(&self.title), MAX_TITLE_CHARS);
        self.message = truncate_chars(&self.message, MAX_MESSAGE_CHARS);
        if let Some(v) = &mut self.reply_placeholder {
            *v = truncate_chars(v, MAX_LABEL_CHARS);
        }
        if let Some(v) = &mut self.reply_label {
            *v = truncate_chars(v, MAX_LABEL_CHARS);
        }
        if let Some(buttons) = &mut self.approval {
            buttons.truncate(MAX_APPROVAL_BUTTONS);
            for button in buttons.iter_mut() {
                button.label = truncate_chars(&button.label, MAX_LABEL_CHARS);
            }
        }
    }

    pub fn validate_limits(&self) -> Result<(), String> {
        let check = |name: &str, value: Option<&str>, max: usize| -> Result<(), String> {
            match value {
                Some(v) if v.chars().count() > max => {
                    Err(format!("Toast field {name} exceeds {max} characters"))
                }
                _ => Ok(()),
            }
        };
        check("open", self.open.as_deref(), MAX_ARGUMENT_CHARS)?;
        check("reply", self.reply.as_deref(), MAX_ARGUMENT_CHARS)?;
        check("sound", self.sound.as_deref(), MAX_PATH_CHARS)?;
        check(
            "fallbackSound",
            self.fallback_sound.as_deref(),
            MAX_PATH_CHARS,
        )?;
        check("assetsDir", self.assets_dir.as_deref(), MAX_PATH_CHARS)?;
        check("appId", self.app_id.as_deref(), MAX_LABEL_CHARS)?;
        if let Some(buttons) = &self.approval {
            for button in buttons {
                check(
                    "approval.argument",
                    Some(&button.argument),
                    MAX_ARGUMENT_CHARS,
                )?;
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ToastCommand {
    Show(ShowToastPayload),
    ReplyKeys { armed: bool },
    Ack { id: u64, ok: bool },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActivateInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ToastEvent {
    Ready {
        protocol_version: u32,
        version: String,
    },
    /// Explicit protocol-level error (unknown command, oversized line,
    /// malformed command without a show id). Older JS hosts ignore unknown
    /// event types, so this is additive.
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u64>,
        error: String,
    },
    ShowResult {
        id: u64,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Activate {
        id: u64,
        argument: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        input: Option<ActivateInput>,
    },
}

impl ToastEvent {
    pub fn ready() -> Self {
        Self::Ready {
            protocol_version: PROTOCOL_VERSION,
            version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BadgeStart {
    pub host_pid: u32,
    #[serde(default)]
    pub window_title: String,
    pub count: i32,
    pub max_minutes: f64,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum BadgeControl {
    Set { count: i32 },
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteKind {
    Reply,
    Decision,
    Open,
}

#[allow(dead_code)] // kept as the base-id predicate for tests/callers
/// Base (pre-instance-derivation) app ids. For the ids this process
/// actually owns, see `crate::instance::is_known_app_id_for`.
pub fn is_known_app_id(app_id: &str) -> bool {
    crate::instance::is_base_app_id(app_id)
}

fn is_hex32(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Validates activation argument format: `<32-hex>(:<32-hex>)?(:decision|:open)?`.
pub fn parse_activation_route(arguments: &str) -> Option<RouteKind> {
    if arguments.is_empty() {
        return None;
    }
    let (core, kind) = if let Some(rest) = arguments.strip_suffix(":decision") {
        (rest, RouteKind::Decision)
    } else if let Some(rest) = arguments.strip_suffix(":open") {
        (rest, RouteKind::Open)
    } else {
        (arguments, RouteKind::Reply)
    };
    if is_hex32(core) {
        return Some(kind);
    }
    if let Some((first, second)) = core.split_once(':') {
        if is_hex32(first) && is_hex32(second) {
            return Some(kind);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_known_app_ids() {
        assert!(is_known_app_id("KeS1Ke.DSH"));
        for n in 2..=5 {
            assert!(is_known_app_id(&format!("KeS1Ke.DSH.{n}")));
        }
        assert!(!is_known_app_id("KeS1Ke.DSH.1"));
        assert!(!is_known_app_id("KeS1Ke.DSH.6"));
        assert!(!is_known_app_id("Other.App"));
    }

    #[test]
    fn parses_activation_routes() {
        let tok = "0123456789abcdef0123456789abcdef";
        let pipe = "fedcba9876543210fedcba9876543210";
        assert_eq!(parse_activation_route(tok), Some(RouteKind::Reply));
        assert_eq!(
            parse_activation_route(&format!("{tok}:decision")),
            Some(RouteKind::Decision)
        );
        assert_eq!(
            parse_activation_route(&format!("{tok}:open")),
            Some(RouteKind::Open)
        );
        assert_eq!(
            parse_activation_route(&format!("{pipe}:{tok}:open")),
            Some(RouteKind::Open)
        );
        assert_eq!(parse_activation_route(""), None);
        assert_eq!(parse_activation_route("bad"), None);
        assert_eq!(parse_activation_route(&format!("{tok}:other")), None);
        assert_eq!(
            parse_activation_route(&format!("{}:open", "A".repeat(32))),
            None
        );
    }

    #[test]
    fn deserializes_toast_commands_and_serializes_events() {
        let cmd: ToastCommand = serde_json::from_str(
            r#"{"type":"show","id":7,"title":"Hi","message":"Done","appId":"KeS1Ke.DSH.2"}"#,
        )
        .unwrap();
        match cmd {
            ToastCommand::Show(p) => {
                assert_eq!(p.id, 7);
                assert_eq!(p.title, "Hi");
                assert_eq!(p.app_id.as_deref(), Some("KeS1Ke.DSH.2"));
            }
            _ => panic!("expected Show"),
        }

        let keys: ToastCommand =
            serde_json::from_str(r#"{"type":"reply-keys","armed":true}"#).unwrap();
        assert_eq!(keys, ToastCommand::ReplyKeys { armed: true });

        let ack: ToastCommand =
            serde_json::from_str(r#"{"type":"ack","id":4,"ok":false}"#).unwrap();
        assert_eq!(ack, ToastCommand::Ack { id: 4, ok: false });

        let ready = serde_json::to_string(&ToastEvent::ready()).unwrap();
        assert_eq!(
            ready,
            format!(
                r#"{{"type":"ready","protocolVersion":1,"version":"{}"}}"#,
                env!("CARGO_PKG_VERSION")
            )
        );

        let err = serde_json::to_string(&ToastEvent::Error {
            id: None,
            error: "Unknown toast command: bogus".to_string(),
        })
        .unwrap();
        assert_eq!(
            err,
            r#"{"type":"error","error":"Unknown toast command: bogus"}"#
        );

        let res = serde_json::to_string(&ToastEvent::ShowResult {
            id: 7,
            ok: true,
            error: None,
        })
        .unwrap();
        assert_eq!(res, r#"{"type":"show-result","id":7,"ok":true}"#);
    }
    #[test]
    fn truncates_on_char_boundaries() {
        assert_eq!(truncate_chars("hello", 10), "hello");
        assert_eq!(truncate_chars("hello", 5), "hello");
        assert_eq!(truncate_chars("hello!", 5), "hell\u{2026}");
        assert_eq!(
            truncate_chars("\u{4e2d}\u{6587}\u{6807}\u{9898}x", 3),
            "\u{4e2d}\u{6587}\u{2026}"
        );
        assert_eq!(truncate_chars("abc", 0), "");
        assert_eq!(truncate_chars("", 3), "");
    }

    #[test]
    fn normalizes_multiline_titles_during_sanitize() {
        let mut payload = ShowToastPayload {
            title: "  阅读项目  \r\n\t  ESP32-S3交互式速览\n模块开关  ".to_string(),
            message: "第一行\n第二行".to_string(),
            ..Default::default()
        };
        payload.sanitize();
        assert_eq!(payload.title, "阅读项目 ESP32-S3交互式速览 模块开关");
        assert_eq!(payload.message, "第一行\n第二行");
    }

    #[test]
    fn sanitizes_and_validates_payload_limits() {
        let mut payload = ShowToastPayload {
            title: "t".repeat(300),
            message: "m".repeat(2000),
            approval: Some(
                (0..6)
                    .map(|i| ApprovalButton {
                        label: format!("b{i}"),
                        argument: "a".repeat(32),
                    })
                    .collect(),
            ),
            ..Default::default()
        };
        payload.sanitize();
        assert_eq!(payload.title.chars().count(), MAX_TITLE_CHARS);
        assert_eq!(payload.message.chars().count(), MAX_MESSAGE_CHARS);
        assert_eq!(
            payload.approval.as_ref().unwrap().len(),
            MAX_APPROVAL_BUTTONS
        );
        assert!(payload.validate_limits().is_ok());

        payload.open = Some("x".repeat(MAX_ARGUMENT_CHARS + 1));
        assert!(payload.validate_limits().is_err());
    }

    #[test]
    fn capped_line_reader_discards_oversized_lines() {
        let data = b"short\nthis-line-is-way-too-long\nafter\nlast-no-newline";
        let mut reader = io::BufReader::new(&data[..]);
        assert_eq!(
            read_line_capped(&mut reader, 8).unwrap(),
            Some(Ok("short".to_string()))
        );
        assert_eq!(read_line_capped(&mut reader, 8).unwrap(), Some(Err(())));
        assert_eq!(
            read_line_capped(&mut reader, 8).unwrap(),
            Some(Ok("after".to_string()))
        );
        // 16 bytes > cap 8, even without a trailing newline.
        assert_eq!(read_line_capped(&mut reader, 8).unwrap(), Some(Err(())));
        assert_eq!(read_line_capped(&mut reader, 8).unwrap(), None);

        let mut empty = io::BufReader::new(&b""[..]);
        assert_eq!(read_line_capped(&mut empty, 8).unwrap(), None);
        let mut crlf = io::BufReader::new(&b"a\r\n"[..]);
        assert_eq!(
            read_line_capped(&mut crlf, 8).unwrap(),
            Some(Ok("a".to_string()))
        );
    }
}
