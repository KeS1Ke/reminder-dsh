# reminder-dsh

**English** · [Simplified Chinese](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/%40kesike%2Freminder-dsh?color=cb3837)](https://www.npmjs.com/package/@kesike/reminder-dsh) ![Windows x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4) [![MITNC-1.0](https://img.shields.io/badge/MITNC--1.0-555)](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)

Leave DeepSeek Harness running in the background. A Windows notification tells you which session finished, asked a question, or needs your approval.

## What you can do from a notification

| Event | Action |
| --- | --- |
| A main session finishes | Read the summary and send one follow-up directly to the original session. |
| The assistant needs input | Preview the first question and open the conversation to answer. |
| A tool requests approval | Review the tool and reason, then allow the request once or deny it. |
| Several tasks finish while you work | Enable the taskbar badge to count unread completions. Returning to the window clears the count. |

## Install

Run the DSH backend in an interactive Windows 10 or 11 x64 desktop session. Supported versions are Node.js `^24.22.3 || >=26.13.1` and DSH `>=0.2.2-rc.1 <0.4.0`.

**DSH Desktop** — run this command and restart the app.

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

**DSH Web** — install on the Windows machine hosting the backend. Replace `web` with your profile name if needed, then restart the backend.

```powershell
dsh plugin --profile web add @kesike/reminder-dsh
```

## Choose how to be notified

Open **Settings → Notifications**. Windows notifications, task summaries, and sound start enabled. The taskbar badge starts off.

- **Screen sharing** — turn off system notifications and enable the badge to see only the completion count.
- **Fewer interruptions** — increase the completion interval from its 10-second default. Questions and approvals still arrive immediately.
- **Custom sound** — upload a WAV or MP3 clip up to five seconds long. The new sound takes effect immediately.

Click **Save** after changing switches or intervals. The next notification uses the new settings.

> Previews can appear on the lock screen. AI summaries send the final reply to the session model. Even with summaries off, a missing title can trigger one model call per session. Both features may incur charges.

[Configuration and removal](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.md) · [License](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
