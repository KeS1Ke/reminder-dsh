# reminder-dsh

**English** · [Simplified Chinese](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md)

Get Windows notifications when DeepSeek Harness finishes a task, asks a question, or needs approval. Reply from a notification, approve a request, or track unread tasks on the taskbar.

## Install

Run the DSH backend in an interactive Windows 10 or 11 x64 session with Node.js `^24.22.3 || >=26.13.1` and DSH `>=0.2.2-rc.1 <0.4.0`.

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

Restart DSH Desktop and open **Settings → Notifications**. For DSH Web, replace `desktop` with your backend profile.

> Previews may appear on the lock screen. AI titles and summaries may incur model charges. Even with summaries off, a fallback title can trigger one model call per session.

[Settings and removal](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.md) · [npm](https://www.npmjs.com/package/@kesike/reminder-dsh) · [License](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
