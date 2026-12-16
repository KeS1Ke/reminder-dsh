//! Pure decision logic for the reply Enter hook (no Win32), so it is unit
//! testable on any platform.

/// How long an `arm()` stays in effect without a fresh arm. The JS host
/// disarms explicitly in the normal flow; this TTL is the safety net for a
/// host that died / forgot, so the global keyboard hook cannot stay armed
/// indefinitely. Five minutes comfortably covers noticing the toast, opening
/// the action center and typing a reply (each new reply toast re-arms and
/// refreshes the deadline); after it lapses Enter just inserts a newline
/// again and the toast's send button still works.
pub const ARM_TTL_MS: u64 = 5 * 60 * 1000;

pub fn arm_deadline_ms(now_ms: u64) -> u64 {
    now_ms.saturating_add(ARM_TTL_MS)
}

pub fn armed_expired(now_ms: u64, deadline_ms: u64) -> bool {
    deadline_ms != 0 && now_ms >= deadline_ms
}

pub fn should_send(shift: bool, ctrl: bool, alt: bool, has_text: bool) -> bool {
    has_text && !shift && !ctrl && !alt
}

pub fn is_text_key(vk: u32, ctrl: bool) -> bool {
    if ctrl {
        return vk == 0x56;
    }
    if (0x30..=0x39).contains(&vk) {
        return true;
    }
    if (0x41..=0x5A).contains(&vk) {
        return true;
    }
    if (0x60..=0x6F).contains(&vk) {
        return true;
    }
    if vk == 0x20 {
        return true;
    }
    if (0xBA..=0xC0).contains(&vk) {
        return true;
    }
    if (0xDB..=0xDE).contains(&vk) {
        return true;
    }
    vk == 0xE7
}

const VK_BACKSPACE: u32 = 0x08;
const VK_DELETE: u32 = 0x2E;
const VK_A: u32 = 0x41;
const VK_V: u32 = 0x56;
const VK_X: u32 = 0x58;
/// Reply text is capped at 8000 UTF-16 units on activation; counting beyond
/// that only risks overflow on a held key.
const MAX_UNITS: i32 = 8000;

/// Heuristic model of "does the reply box contain text". We cannot read the
/// toast's text box, so we count typed units and model the editing gestures
/// that change the count non-incrementally (select-all + delete/retype,
/// word delete, cut). The bias is conservative: when unsure we under-count,
/// so Enter falls back to inserting a newline instead of "sending" an
/// actually-empty reply.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReplyTextState {
    pub units: i32,
    pub all_selected: bool,
}

impl ReplyTextState {
    pub fn has_text(&self) -> bool {
        self.units > 0
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn note_input(&mut self, vk: u32, ctrl: bool, shift: bool) {
        if ctrl && vk == VK_A {
            // Select-all only matters if there is something to select.
            self.all_selected = self.units > 0;
            return;
        }
        if ctrl && (vk == VK_BACKSPACE || vk == VK_DELETE) {
            // Word delete: unknown word length, assume it may empty the box.
            self.units = 0;
            self.all_selected = false;
            return;
        }
        if (ctrl && vk == VK_X) || (shift && vk == VK_DELETE) {
            // Cut: only modelled when we know the whole text is selected.
            if self.all_selected {
                self.units = 0;
                self.all_selected = false;
            }
            return;
        }
        if ctrl && vk == VK_V {
            self.units = if self.all_selected {
                1
            } else {
                (self.units + 1).min(MAX_UNITS)
            };
            self.all_selected = false;
            return;
        }
        if ctrl {
            // Other Ctrl chords (copy, undo, navigation...) do not reliably
            // change the text; leave the model untouched. Undo in particular
            // is unknowable, and under-counting is the safe direction.
            return;
        }
        if vk == VK_BACKSPACE || vk == VK_DELETE {
            if self.all_selected {
                self.units = 0;
                self.all_selected = false;
            } else if self.units > 0 {
                self.units -= 1;
            }
            return;
        }
        if is_text_key(vk, false) {
            self.units = if self.all_selected {
                1
            } else {
                (self.units + 1).min(MAX_UNITS)
            };
            self.all_selected = false;
            return;
        }
        // Navigation / function keys collapse any selection.
        if matches!(
            vk,
            0x21..=0x28 // PgUp/PgDn/End/Home/arrows
        ) {
            self.all_selected = false;
        }
    }
}

/// Backspace/Delete undoes one typed unit and never invents text.
/// Paste and committed Unicode count as one unit.
/// (Stateless wrapper kept for simple callers/tests.)
#[allow(dead_code)]
pub fn note_input(units: i32, vk: u32, ctrl: bool) -> i32 {
    let mut state = ReplyTextState {
        units,
        all_selected: false,
    };
    state.note_input(vk, ctrl, false);
    state.units
}

/// Only an active IME composition string should consume Enter instead of sending.
pub fn pass_enter_to_ime(composing: bool) -> bool {
    composing
}

pub fn is_shell_experience_host_exe(image_path: &str) -> bool {
    let trimmed = image_path.trim_end_matches('\0');
    let file_name = trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed);
    file_name.eq_ignore_ascii_case("ShellExperienceHost.exe")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enter_sends_reply_and_shift_enter_keeps_newline() {
        assert!(should_send(false, false, false, true));
        assert!(!should_send(true, false, false, true));
        assert!(!should_send(false, true, false, true));
        assert!(!should_send(false, false, true, true));
        assert!(!should_send(false, false, false, false));
    }

    #[test]
    fn reply_text_tracking_sends_on_first_enter_unless_composing() {
        let u = note_input(0, 0x41, false);
        let u = note_input(u, 0x31, false); // e.g. IME candidate selection via digit 1
        assert!(should_send(false, false, false, u > 0));
        assert!(!pass_enter_to_ime(false));
        assert!(pass_enter_to_ime(true));

        let u = note_input(0, 0x41, false);
        let u = note_input(u, 0x08, false);
        assert_eq!(u, 0);
        assert_eq!(note_input(0, 0x08, false), 0);
        assert_eq!(note_input(0, 0x56, true), 1);
    }

    #[test]
    fn select_all_then_delete_or_retype() {
        let mut s = ReplyTextState::default();
        for _ in 0..5 {
            s.note_input(0x41, false, false);
        }
        assert_eq!(s.units, 5);
        s.note_input(0x41, true, false); // Ctrl+A
        assert!(s.all_selected);
        s.note_input(0x08, false, false); // Backspace clears everything
        assert_eq!(s.units, 0);
        assert!(!s.has_text());

        // Select-all then type replaces with the single new unit.
        s.note_input(0x41, false, false);
        s.note_input(0x41, false, false);
        s.note_input(0x41, true, false);
        s.note_input(0x42, false, false);
        assert_eq!(s.units, 1);

        // Select-all then paste replaces, cut clears.
        s.note_input(0x41, true, false);
        s.note_input(0x56, true, false);
        assert_eq!(s.units, 1);
        s.note_input(0x41, true, false);
        s.note_input(0x58, true, false); // Ctrl+X
        assert_eq!(s.units, 0);

        // Ctrl+A on an empty box does not invent a selection.
        s.note_input(0x41, true, false);
        assert!(!s.all_selected);
        s.note_input(0x41, false, false);
        assert_eq!(s.units, 1);
    }

    #[test]
    fn word_delete_and_navigation_are_conservative() {
        let mut s = ReplyTextState::default();
        for _ in 0..4 {
            s.note_input(0x41, false, false);
        }
        s.note_input(0x08, true, false); // Ctrl+Backspace
        assert_eq!(s.units, 0);

        s.note_input(0x41, false, false);
        s.note_input(0x41, true, false); // Ctrl+A
        s.note_input(0x25, false, false); // Left arrow collapses selection
        assert!(!s.all_selected);
        assert_eq!(s.units, 1);
        s.note_input(0x08, false, false);
        assert_eq!(s.units, 0);
    }

    #[test]
    fn arm_ttl_expiry() {
        assert!(!armed_expired(1_000, 0)); // no deadline set
        let deadline = arm_deadline_ms(1_000);
        assert_eq!(deadline, 1_000 + ARM_TTL_MS);
        assert!(!armed_expired(deadline - 1, deadline));
        assert!(armed_expired(deadline, deadline));
        assert!(armed_expired(deadline + 1, deadline));
    }

    #[test]
    fn matches_shell_experience_host_path() {
        assert!(is_shell_experience_host_exe(
            r"C:\Windows\SystemApps\ShellExperienceHost_cw5n1h2txyewy\ShellExperienceHost.exe"
        ));
        assert!(is_shell_experience_host_exe("shellexperiencehost.exe"));
        assert!(!is_shell_experience_host_exe(r"C:\Windows\explorer.exe"));
    }
}
