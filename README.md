# reminder-dsh

Native Windows reminders for DeepSeek Harness (DSH). Completion and approval toasts use the session title, and you can reply or handle an approval from the notification. An optional taskbar badge counts completions while the DSH window is in the background.

DeepSeek Harness 的 Windows 提醒插件。完成和审批通知以会话标题为标题，支持可选 AI 总结、通知内回复和审批，也可以在任务栏显示未查看的完成数。打开 **设置 → 通知** 即可配置。

[简体中文安装与使用说明](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md) · [npm package](https://www.npmjs.com/package/@kesike/reminder-dsh)

## What's new in 0.2.6

- The main package, the `@kesike/reminder-dsh-win32-x64` helper subpackage, and the native helper are version-aligned at 0.2.6.
- Helper delivery is documented as it actually works: a SHA-256-verified download from the matching GitHub Release (an `optionalDependencies` subpackage route is prepared in this repo and will be enabled once that subpackage is published to npm) (see [How the native helper is obtained](#how-the-native-helper-is-obtained)).
- Toast activation routes (reply, approval decision, open-session) carry an instance identifier, so a click is only honoured by the backend instance that sent the toast. Running several enabled backends/profiles for the same Windows user is still not fully supported; see [Multiple backends or profiles](#multiple-backends-or-profiles).
- Uninstall leftovers (per-user registry keys, Start menu shortcuts, cache and custom-sound folders) and how to remove them manually are documented under [Profile configuration and removal](#profile-configuration-and-removal).

## Install or update / 安装或更新

Requirements are Windows 10 or 11 **x64** with an interactive desktop session, Node.js `^24.22.3 || >=26.13.1`, and DSH `>=0.2.2-rc.1 <0.4.0` (tested with DSH `0.3.0-rc.2`). No PowerShell 7 (`pwsh.exe`), Rust toolchain, or runtime C# compilation is required for a normal npm install. Both system notifications and the taskbar badge run on the machine hosting the DSH backend, so that backend must be the Windows machine; the browser or Desktop window you look at may be elsewhere only if the backend is on Windows.

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

Restart DSH Desktop after installation or an update. For DSH Web, use the profile that runs your Windows backend, for example `dsh plugin --profile web add @kesike/reminder-dsh`, then restart that backend.

桌面版执行上面的命令后重启 DSH。Web 版请把 `desktop` 换成实际运行 Windows 后端的 profile，然后重启该后端。

### How the native helper is obtained

Notifications and the badge are shown by a small native Rust helper, `dsh-reminder-helper.exe` (Windows x64 only). It reaches your machine through one of these routes, in the order the plugin looks for it:

1. **`DSH_REMINDER_HELPER_PATH`** — if you set this environment variable, that binary is used as-is. Only point it at a build you trust; the plugin does not verify a binary you supply this way.
2. **The `@kesike/reminder-dsh-win32-x64` subpackage** — if that package is present in `node_modules` (for example installed manually), the plugin uses the helper inside it. It is not yet declared under `optionalDependencies`, because the subpackage has not been published to npm; declaring an unpublished optional dependency would break `npm ci`. Once it is published, the main package will declare it at the same version so npm installs it automatically only on `win32`/`x64`.
3. **A download by `postinstall`** — if no helper is found at install time, the `postinstall` script downloads `dsh-reminder-helper-win32-x64.exe` and its `dsh-reminder-helper-win32-x64.exe.sha256` checksum file from the GitHub Release tagged `v<package version>` of `KeS1Ke/reminder-dsh`, verifies the SHA-256 digest, and only then writes the binary into the package's `bin/` folder. If the download fails at install time (for example, you are offline), installation still succeeds with a warning and the download is retried when the first reminder is sent; if the package folder is not writable at that point, the verified binary is cached under `%LOCALAPPDATA%\kesike-reminder-dsh\bin\<version>\` instead.
4. **A local build** — a helper built from `native/Cargo.toml` at `native/target/release/dsh-reminder-helper.exe` (source checkouts), as described below.

**Opting out of the download.** Set `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` in the environment of the install command to disable the automatic helper download:

```powershell
$env:REMINDER_DSH_SKIP_HELPER_DOWNLOAD = '1'
dsh plugin --profile desktop add @kesike/reminder-dsh
```

With the download disabled, a helper must come from the optional subpackage, `DSH_REMINDER_HELPER_PATH`, or a local build; otherwise notifications and the badge stay unavailable (the rest of DSH is unaffected).

**Residual supply-chain risk, stated plainly.** The SHA-256 check proves the downloaded binary matches the checksum file published in the same GitHub Release; it protects against a corrupted or truncated download and against a mismatched asset, but the checksum comes from the same release, so it does not protect against a compromised GitHub account or release. The helper executable is **not Authenticode code-signed**: Windows cannot show a verified publisher for it, and SmartScreen or antivirus software may warn about it. If that is not acceptable, disable the download as above, build the helper from source, and point `DSH_REMINDER_HELPER_PATH` at your build.

**GitHub source installs.** Installing with `github:KeS1Ke/reminder-dsh` in place of the npm package name gives you the source tree, which does not contain a prebuilt helper. The same `postinstall` download then applies, using the version in the source `package.json` to pick the release tag, so it needs network access and a published release asset for that version. To avoid the download, build the helper on Windows x64 with `cargo build --release --manifest-path native/Cargo.toml` (the runtime then finds `native/target/release/dsh-reminder-helper.exe`), or set `DSH_REMINDER_HELPER_PATH` to your compiled binary.

### Non-Windows backends

This plugin only does something on a Windows x64 backend. On macOS, Linux, or Windows ARM64 there are no toasts, no taskbar badge, and no helper download. The settings entry may still be visible in the DSH web UI (the settings page is part of the browser client), but changing it has no reminder effect until the plugin runs in a Windows backend, and the custom-sound upload and session-open routes are unavailable there. Install the plugin into the profile whose backend runs on Windows.

## Choose what you see

Open **Settings → Notifications** in DSH.

| Setting | Default | What it controls |
| --- | --- | --- |
| Windows system notifications | On | Native completion and approval toasts |
| Show task summary in notifications | On | A short AI summary of the final answer in completion toasts; off shows only the session title and skips the summary model call |
| Notification sound | On | A one-second ding with each toast, or a wav / mp3 upload of up to 5 seconds; off leaves notification sound to Windows and its own settings |
| Notification interval | 10 seconds | Minimum time between completion toast submissions, from 1 to 300 seconds; approval toasts are not delayed by this interval |
| Taskbar completion badge | Off | Unread completion count on the DSH taskbar icon |
| Target window title contains | Blank | Automatic window matching, or a unique title substring you specify |

All fields on the page — switches, the interval, the window title, and the advanced settings (fallback title and message, summary length, and summary timeout) — are staged together and applied with the single **Save** button at the bottom of the page; **Cancel** discards every pending change. There are no per-field save buttons. The one exception is the custom sound: uploading or resetting it takes effect immediately, without **Save**. Saved settings apply to subsequent notifications without restarting the plugin.

## Notifications and taskbar badge

- **Completion.** A toast follows a successful main-session turn once the session becomes idle. Concurrent completions are queued in order. Subagents, cancelled or failed turns, and restored history are excluded. The session title identifies the conversation, with a configured fallback when no title is available.
- **Several toasts at once.** The plugin rotates through five of its own notification identities (`KeS1Ke.DSH` through `KeS1Ke.DSH.5`) so Windows stacks a new banner above a banner that is still visible, instead of replacing it. Once all five identities are in use, a further toast reuses an identity and may replace that identity's older banner. Registering these identities writes per-user registry keys and, when DSH Desktop is found, per-user Start menu shortcuts; see the removal section for exactly what is created. A custom sound is stored in `%LOCALAPPDATA%\KeS1Ke\reminder-dsh\`, not in a Windows system sound folder.
- **AI summary.** The plugin makes an auxiliary request through the session's configured model and asks for a short Chinese summary of its final text reply, so the final reply is sent to that model provider and the request can add model usage. If the summary fails or times out (15 seconds by default, configurable from 1 to 60 seconds in the advanced settings), the toast falls back to a labeled excerpt of the final reply instead of waiting longer. Disable summaries to skip this request.
- **Quick reply.** Send one reply per completion toast back to its original session within 24 hours while the original session and backend are available.
- **Approval.** The toast shows the requesting tool and the approval reason. **Allow** grants the current request once and **Reject** declines it. The toast and the in-session card share the same pending approval.
- **Privacy on the lock screen.** Toast text is ordinary Windows notification content: the session title, the AI summary or excerpt, and for approvals the tool name and reason (which can contain file paths or command details) may be visible in banners, in Notification Center, and on the lock screen, depending on your Windows notification settings. If that is a concern, hide notification content on the lock screen or turn off notifications for the app in **Windows Settings → System → Notifications**, and consider disabling summaries.
- **Taskbar badge.** Completed turns increase the count while the target window is in the background. Bringing it to the foreground clears the count. Counts above 99 appear as `99+`. For DSH Web, leave the DSH tab selected in its browser window.

## Opening a session from a toast

Click the body of a completion or approval toast to request its original session. The backend keeps the latest click until the focused DSH interface acknowledges it. The helper clears the inherited Electron Node-mode environment variable so `dsh://open` starts Desktop in GUI mode.

Windows click delivery and foreground activation can still be intermittent. If DSH stays in the background or the session does not switch, open DSH and select the session named in the notification. Test with a fresh toast after upgrading or restarting. Existing toasts can outlive the backend and their local routes.

Windows manages banners and Notification Center. The plugin uses per-user notification identities and, when it finds DSH Desktop, per-user Start menu shortcuts. Interaction routes run through the native helper's COM activator (`toast-host`) over JSON-lines stdio.

## Multiple backends or profiles

Enable this plugin in **only one** backend/profile per Windows user account — for example, in the Desktop profile or in one Web profile, not both. If several enabled instances run at the same time for the same Windows user:

- the same or parallel sessions can produce duplicate toasts, one per instance;
- the instances share the five notification identities, the COM activator registration, the registry keys, and the Start menu shortcuts, so banner stacking and Notification Center grouping are shared rather than per-instance;
- taskbar badge counts contend: each instance sets and clears the badge on the same target window, so the visible count is whichever instance wrote last;
- click, reply, and approval routing would be ambiguous, because Windows delivers an activation to one registered activator, not necessarily to the instance that sent the toast.

As a mitigation, activation routes now carry an instance identifier, and a route is only honoured by the instance that created it; another instance will not reply to, approve, or open a session for a toast it did not send. That prevents acting on the wrong backend, but it does not deduplicate notifications, isolate the shared identities or badge, or make old toasts from a previous version or a stopped instance work — those interactions can simply fail. The residual risk remains, so if you must run several backends, leave notifications and the badge enabled in one profile and turn them off in the others.

## Profile configuration and removal

Profile overrides use the `dsh-reminder` entry in `cordis.patch.yml` with separate `popup` and `taskbar` settings. See [example.patch.yml](https://github.com/KeS1Ke/reminder-dsh/blob/main/example.patch.yml). If you are migrating from `@kesike/dsh-taskbar-reminder`, remove that package and rename its `dsh-taskbar-reminder` entry while keeping its configuration. Remove a separate `dsh-winreminder` install if present to prevent duplicate notifications.

To remove this plugin, run `dsh plugin --profile desktop remove @kesike/reminder-dsh` with your actual profile name, remove any manual `dsh-reminder` override, and restart DSH. Repeat for every profile you installed it into. A helper downloaded into the package's `bin/` folder is removed together with the package.

Uninstalling does **not** automatically remove the per-user items the plugin registered with Windows. If no other profile or instance still uses the plugin, you can delete them manually:

- **Registry:** the keys `HKCU\Software\Classes\AppUserModelId\KeS1Ke.DSH[.2-.5]`, plus per-instance variants with an `.I<16hex>` suffix (e.g. `KeS1Ke.DSH.2.I0123456789abcdef`) — the JS host always derives a per-instance identity, so the suffixed keys are the ones actually created at runtime (display name, icon, activator, and shortcut target values).
- **Start menu shortcuts:** the folder `%APPDATA%\Microsoft\Windows\Start Menu\Programs\DeepSeek Harness Notifications\`, containing up to five shortcuts per instance (`DeepSeek Harness (<8hex>).lnk`, `DeepSeek Harness 2 (<8hex>).lnk`, …). These are only created when DSH Desktop is detected.

The helper can remove the registry keys and shortcuts itself — `--cleanup --all` enumerates every per-instance identity (recommended, since the derived instance id is not knowable by hand); plain `--cleanup` removes only the legacy keys, or the instance named by `REMINDER_DSH_INSTANCE_ID` (normalized exactly like the JS host):
- **Helper cache:** `%LOCALAPPDATA%\kesike-reminder-dsh\`, which holds downloaded helper binaries under `bin\<version>\`.
- **Custom sound:** `%LOCALAPPDATA%\KeS1Ke\reminder-dsh\`, which holds an uploaded `notification-sound.wav` or `notification-sound.mp3`.

```powershell
# Point this at any copy of the helper (package bin/, cache, or your own build):
& "$env:LOCALAPPDATA\kesike-reminder-dsh\bin\<version>\dsh-reminder-helper.exe" --cleanup --all
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\kesike-reminder-dsh", "$env:LOCALAPPDATA\KeS1Ke\reminder-dsh" -ErrorAction SilentlyContinue
```

You may also clear the app's entries in Notification Center and in **Windows Settings → System → Notifications**. Deleting the registry keys or shortcuts while the plugin is still installed is harmless but pointless: they are recreated the next time a toast is sent.

## Development

```powershell
cargo test --locked --manifest-path native/Cargo.toml
cargo build --release --locked --manifest-path native/Cargo.toml
npm ci --ignore-scripts
npm test
npm run test:settings-ui
npm pack --dry-run
```

Use `npm run test:popup` for a sample Windows toast and `npm run test:taskbar -- "window title"` for a native badge check. Set `DSH_REMINDER_HELPER_PATH` to test a custom `dsh-reminder-helper.exe` build, or `CHROMIUM_PATH` if the settings test needs a specific Chromium executable. `npm ci --ignore-scripts` skips the `postinstall` helper download, so use a locally built helper during development.

The settings UI browser test bundles React and `react-dom/client` in memory with esbuild (a devDependency used only by that test, not at runtime) because React 19 no longer ships UMD builds.

CI currently runs the Node test suite on Ubuntu and Windows with Node 24, builds and tests the Rust helper on a Windows runner, and dry-run packs both npm tarballs. A stricter release check (`.github/scripts/check-release-packages.mjs`: exact version alignment across the main package, helper subpackage, Cargo crate and lockfile, no `bin/` in the main tarball, helper tarball limited to the binary plus docs/license) plus a Node 26 matrix entry are prepared but not yet wired into the workflow. For a release, keep the main package, the helper subpackage, and the native crate at the same version; publish both npm packages at that version and attach `dsh-reminder-helper-win32-x64.exe` plus its `.sha256` checksum file to the matching `v<version>` GitHub Release, since the `postinstall` fallback downloads exactly those assets. `publishConfig` targets `https://registry.npmjs.org/`.

Source and icon licensing are available in the [repository](https://github.com/KeS1Ke/reminder-dsh). The plugin is distributed under [MIT](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE).
