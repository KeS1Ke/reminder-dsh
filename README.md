# reminder-dsh

Native Windows reminders for DeepSeek Harness (DSH). Completion and approval toasts use the session title, and you can reply or handle an approval from the notification. An optional taskbar badge counts completions while the DSH window is in the background.

DeepSeek Harness 的 Windows 提醒插件。完成和审批通知以会话标题为标题，支持可选 AI 总结、通知内回复和审批，也可以在任务栏显示未查看的完成数。打开 **设置 → 通知** 即可配置。

[简体中文安装与使用说明](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md) · [npm package](https://www.npmjs.com/package/@kesike/reminder-dsh)

## What's new in 0.2.5

0.2.5 is a compatibility release for DSH 0.3; notification behavior is unchanged.

- DSH compatibility now covers `>=0.2.2-rc.1 <0.4.0`, verified with DSH `0.3.0-rc.2`.
- The Node.js requirement matches DSH 0.3: `^24.22.3 || >=26.13.1`.
- The test stack is updated to Cordis 4.2, Cordis Loader 1.2, `@deepseek-ai/dsh-llm` 0.3.0-rc.2, and React 19.3.1. Because React 19 no longer publishes UMD builds, the settings UI browser test bundles React and `react-dom/client` in memory with esbuild.
- The npm package includes the prebuilt Windows x64 Rust helper, so npm installations need no Rust toolchain or separate helper download.

## Install or update / 安装或更新

Requirements are Windows 10 or 11 with an interactive desktop session, Node.js `^24.22.3 || >=26.13.1`, and DSH `>=0.2.2-rc.1 <0.4.0` (tested with DSH `0.3.0-rc.2`). The npm package includes the prebuilt Windows x64 native Rust helper (`dsh-reminder-helper.exe`) — no PowerShell 7 (`pwsh.exe`), Rust toolchain, or runtime C# compilation is required. Both system notifications and the taskbar badge run on the machine hosting the DSH backend.

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

Restart DSH Desktop after installation or an update. For DSH Web, use the profile that runs your Windows backend, for example `dsh plugin --profile web add @kesike/reminder-dsh`, then restart that backend. For a GitHub source install, use `github:KeS1Ke/reminder-dsh` in place of the npm package name; it does not include the prebuilt helper. On Windows, build `native/Cargo.toml` (the runtime looks for `native/target/release/dsh-reminder-helper.exe`) or set `DSH_REMINDER_HELPER_PATH` to your compiled binary.

桌面版执行上面的命令后重启 DSH。Web 版请把 `desktop` 换成实际运行 Windows 后端的 profile。npm 包已内置 Windows x64 原生 Rust 辅助程序，无需安装 PowerShell 7、Rust 工具链或运行时编译 C#；GitHub 源码安装需在 Windows 上编译 `native/Cargo.toml`，或用 `DSH_REMINDER_HELPER_PATH` 指定编译后的 `dsh-reminder-helper.exe`。

## Choose what you see

Open **Settings → Notifications** in DSH.

| Setting | Default | What it controls |
| --- | --- | --- |
| Windows system notifications | On | Native completion and approval toasts |
| Show task summary in notifications | On | A short AI summary of the final answer in completion toasts |
| Notification sound | On | A one-second ding with each toast, or a wav / mp3 upload of up to 5 seconds |
| Notification interval | 10 seconds | Minimum time between completion toast submissions, from 1 to 300 seconds |
| Taskbar completion badge | Off | Unread completion count on the DSH taskbar icon |
| Target window title contains | Blank | Automatic window matching, or a unique title substring you specify |

Apply switch changes together with **Save** at the bottom of the page. **Cancel** discards pending switch changes. The title and interval fields have separate save buttons. Saved settings apply without restarting the plugin.

## Notifications and taskbar badge

- **Completion.** A toast follows a successful main-session turn once the session becomes idle. Concurrent completions are queued in order. Subagents, cancelled or failed turns, and restored history are excluded. The session title identifies the conversation, with a configured fallback when no title is available.
- **Several toasts at once.** The plugin rotates through its own notification identities so Windows stacks a new banner above a banner that is still visible, instead of replacing it. Nothing in Windows itself is modified. A custom sound stays in the current user's plugin folder.
- **AI summary.** The plugin makes an auxiliary request through the session's configured model and asks for a short Chinese summary of its final text reply. It can add model usage. A failed summary falls back to a labeled excerpt. Disable summaries to skip this request.
- **Quick reply.** Send one reply per completion toast back to its original session within 24 hours while the original session and backend are available.
- **Approval.** The toast shows the requesting tool and reason. **Allow** grants the current request once and **Reject** declines it. The toast and the in-session card share the same pending approval.
- **Taskbar badge.** Completed turns increase the count while the target window is in the background. Bringing it to the foreground clears the count. Counts above 99 appear as `99+`. For DSH Web, leave the DSH tab selected in its browser window.

## Opening a session from a toast

Click the body of a completion or approval toast to request its original session. The backend keeps the latest click until the focused DSH interface acknowledges it. The helper clears the inherited Electron Node-mode environment variable so `dsh://open` starts Desktop in GUI mode.

Windows click delivery and foreground activation can still be intermittent. If DSH stays in the background or the session does not switch, open DSH and select the session named in the notification. Test with a fresh toast after upgrading or restarting. Existing toasts can outlive the backend and their local routes.

Windows manages banners and Notification Center. The plugin uses a per-user notification identity and, when it finds DSH Desktop, a per-user Start menu shortcut. Interaction routes run through the native helper's COM activator (`toast-host`) over JSON-lines stdio.

## Profile configuration and removal

Profile overrides use the `dsh-reminder` entry in `cordis.patch.yml` with separate `popup` and `taskbar` settings. See [example.patch.yml](https://github.com/KeS1Ke/reminder-dsh/blob/main/example.patch.yml). If you are migrating from `@kesike/dsh-taskbar-reminder`, remove that package and rename its `dsh-taskbar-reminder` entry while keeping its configuration. Remove a separate `dsh-winreminder` install if present to prevent duplicate notifications.

To remove this plugin, run `dsh plugin --profile desktop remove @kesike/reminder-dsh` with your actual profile name, remove any manual `dsh-reminder` override, and restart DSH.

## Development

```powershell
cargo test --manifest-path native/Cargo.toml
cargo build --release --manifest-path native/Cargo.toml
npm ci --ignore-scripts
npm test
npm run test:settings-ui
npm pack --dry-run
```

Use `npm run test:popup` for a sample Windows toast and `npm run test:taskbar -- "window title"` for a native badge check. Set `DSH_REMINDER_HELPER_PATH` to test a custom `dsh-reminder-helper.exe` build, or `CHROMIUM_PATH` if the settings test needs a specific Chromium executable.

The settings UI browser test bundles React and `react-dom/client` in memory with esbuild (a devDependency used only by that test, not at runtime) because React 19 no longer ships UMD builds.

For releases, build the helper and copy `native/target/release/dsh-reminder-helper.exe` to `bin/dsh-reminder-helper.exe` before packing or publishing. `npm publish` runs `scripts/prepublish.js` and fails if that file is missing; `publishConfig` targets `https://registry.npmjs.org/`.

Source and icon licensing are available in the [repository](https://github.com/KeS1Ke/reminder-dsh). The plugin is distributed under [MIT](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE).
