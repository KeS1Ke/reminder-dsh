<h1 align="center">reminder-dsh</h1>

<p align="center">
  <strong>Reply to DeepSeek Harness and review approvals from Windows notifications</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@kesike/reminder-dsh"><img src="https://img.shields.io/npm/v/%40kesike%2Freminder-dsh?color=cb3837" alt="npm" /></a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4" alt="Windows 10 / 11 x64" />
  <a href="https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-555" alt="MITNC-1.0" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">Simplified Chinese</a>
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> · <a href="#quick-start">Quick start</a> · <a href="#preferences">Preferences</a> · <a href="#faq">FAQ</a> · <a href="https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.md">Guide</a>
</p>

![Illustrated notification flows for a follow-up, a question and a one-time approval](docs/notifications-en.svg)

<p align="center"><sub>Illustrated examples. Native buttons, generated titles and summaries currently use Chinese.</sub></p>

Keep coding while DeepSeek Harness (DSH) runs your tests. When the suite finishes, send the next instruction from the notification. The [plugin](https://github.com/KeS1Ke/reminder-dsh/blob/main/src/reminder.js) listens for DSH session events and uses a [local Rust helper](https://github.com/KeS1Ke/reminder-dsh/blob/main/native/src/popup/toast.rs) to display native Windows notifications without a third-party push service.

## How it works

### Send a follow-up without switching windows

Suppose you asked DSH to check the sign-in page. When the notification reports that all 12 tests passed, type “Add a timeout test” and send it. The plugin checks that the original session is still active and sends your reply there, even if you have switched windows.

Each completion notification accepts one reply for up to 24 hours while the original session and backend remain available. Click the notification body to open the session and read the full results.

### Answer questions in context

If DSH asks which format to use for a report, the notification previews the first question. Click through to review the options and answer in the conversation. Questions bypass the delay between completion notifications.

### Review a tool request

The notification shows the tool and the reason for the request. Allow it once or deny it directly from the notification. To inspect a command or path first, open the approval card in DSH. Both controls act on [the same request](https://github.com/KeS1Ke/reminder-dsh/blob/main/src/modules/popup/approval.js). Once you decide in DSH, the old notification cannot grant permission again.

## Quick start

Run the DSH backend in a signed-in **Windows 10 or 11 x64** desktop session. Notifications and badges appear on the machine running the backend.

- Node.js `^24.22.3 || >=26.13.1`
- DeepSeek Harness `>=0.2.2-rc.1 <0.4.0`

**DSH Desktop**

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

Quit DSH Desktop completely and reopen it.

<details>
<summary><strong>Install for DSH Web</strong></summary>

Run this command on the Windows machine hosting the backend. Replace `web` with your profile name if it differs, then restart the backend.

```powershell
dsh plugin --profile web add @kesike/reminder-dsh
```

</details>

npm normally installs the native helper alongside the plugin. If no usable copy is available, the plugin downloads it from the matching GitHub release and checks its SHA-256 checksum. The helper is unsigned. You can [disable automatic downloads and build it yourself](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.md#how-the-native-helper-is-obtained).

### Try your first notification

1. Open **Settings → Notifications** and check that **Windows system notifications** is on.
2. In a new main session, ask “What is 17 plus 25?” and switch to another window.
3. When the task finishes, reply “Add 8 to that” from the notification. Open the original session to check that your follow-up arrived.

## Preferences

<p align="center">
  <img src="docs/settings-en.png" width="600" alt="Settings preview showing the default notification interval, summaries, sound and taskbar badge controls" />
</p>

**Track several sessions**

Enable **Windows taskbar completion badge** to count unread completions while the window is in the background. The count displays `99+` above 99 and clears when you focus the window. For screen sharing, keep the badge on and turn off system notifications.

**Space out alerts**

Completion notifications are sent at least 10 seconds apart by default. Choose an interval from 1 to 300 seconds. Questions and approvals bypass this interval. Windows controls how long each banner stays visible.

**Choose what appears in the preview**

Task summaries are on by default. The plugin sends the final text reply to the session model for a summary of up to three lines in Chinese. It skips reasoning and tool calls and keeps the first and last 6,000 characters of long replies. If generation fails or times out, the notification shows an excerpt.

Even with summaries off, a fallback title can trigger a separate model call using up to 300 characters from the first line of your first prompt, at most once per live session. Both features may incur charges. Manually assigned titles are preserved.

> Previews may include conversation text, commands and file paths. Hide them on the lock screen in **Windows Settings → System → Notifications**.

**Pick a sound**

Upload a WAV or MP3 clip up to five seconds long, or restore the default ding. Uploads take effect on the next notification. Click **Save** after changing switches or the interval.

## FAQ

<details>
<summary><strong>Why do only some tasks trigger a notification?</strong></summary>

A completion alert requires a successful turn in a main session that returns to idle. Subsessions, failed or canceled turns and restored history do not trigger one. If new tasks are silent too, check Windows notification permissions and Do Not Disturb on the backend machine.

</details>

<details>
<summary><strong>What if clicking a notification does not open the session?</strong></summary>

Find the session by the title in the notification. An update or backend restart can invalidate older notifications. Try again with a fresh one.

</details>

<details>
<summary><strong>Why is the taskbar badge missing in DSH Web?</strong></summary>

Keep DSH as the selected tab in its browser window, then switch to a different window. If several windows match, enter a unique part of the target window title in the badge settings.

</details>

---

[Configuration and removal](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.md) · [Changelog](https://github.com/KeS1Ke/reminder-dsh/blob/main/CHANGELOG.md) · [Report an issue](https://github.com/KeS1Ke/reminder-dsh/issues) · [License](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
