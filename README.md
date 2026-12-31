# reminder-dsh

**English** | [Simplified Chinese](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md) · [npm](https://www.npmjs.com/package/@kesike/reminder-dsh) · [Releases](https://github.com/KeS1Ke/reminder-dsh/releases)

Native Windows reminders for DeepSeek Harness (DSH). Completion, question, and approval toasts use the session title, with optional AI summaries, quick replies, approval actions, and an optional taskbar badge while the DSH window is in the background. Open **Settings → Notifications** to configure.

With Windows notifications enabled, the plugin can turn a DSH fallback title into a notification-only title using the session model. This is independent of completion summaries. It sends up to 300 characters from the first prompt’s opening line once per live session and may incur a model charge. AI titles fit about 18 Chinese characters. Questions and approvals immediately show a preview that can wrap to two lines while generation is pending. The preview may appear on the lock screen. Manual titles are preserved.

## What's new in 0.2.10

- Long fallback previews can use both title lines. Questions and approvals still appear immediately.
- AI notification titles now have a 2,048-token generation budget and a 15-second timeout. The displayed title stays short.

## What's new in 0.2.9

- Windows notifications allow two title lines and collapse line breaks. Short AI titles keep the action and product name visible when DSH provides a truncated fallback.

## What's new in 0.2.8

- Aligned `@kesike/reminder-dsh`, `@kesike/reminder-dsh-win32-x64`, and the native helper at version `0.2.8` so the published npm packages match the repository's `MITNC-1.0` license update.

## What's new in 0.2.7

- Pending DSH questions now trigger an immediate Windows notification with the first question and a count for batches. Click to answer in the original session. Question text may appear on the lock screen.
- Use the native Send button to reply. The plugin no longer intercepts keyboard input. Fixes cover Unicode paths, burst badge updates, helper version selection and retrying failed session opens.
- Only the latest waiting completion per session is kept. The queue holds up to 64 waiting completions, drops the oldest on overflow and expires entries after ten minutes. Questions and approvals bypass this queue. Turning off summaries hides prepared text on unsent completions.
- The Windows x64 helper is installed automatically at version 0.2.7.

## What's new in 0.2.6

- The main package, the `@kesike/reminder-dsh-win32-x64` helper subpackage, and the native helper are version-aligned at 0.2.6.
- Helper delivery uses the `@kesike/reminder-dsh-win32-x64` optional subpackage on Windows x64, with a SHA-256-verified download from the matching GitHub Release as fallback (see [How the native helper is obtained](#how-the-native-helper-is-obtained)).
- Toast activation routes (reply, approval decision, open-session) carry an instance identifier, so a click is only honoured by the backend instance that sent the toast. Running several enabled backends/profiles for the same Windows user is still not fully supported; see [Multiple backends or profiles](#multiple-backends-or-profiles).
- Uninstall leftovers (per-user registry keys, Start menu shortcuts, cache and custom-sound folders) and how to remove them manually are documented under [Profile configuration and removal](#profile-configuration-and-removal).

## Install or update

Requirements are Windows 10 or 11 **x64** with an interactive desktop session, Node.js `^24.22.3 || >=26.13.1`, and DSH `>=0.2.2-rc.1 <0.4.0` (tested with DSH `0.3.0-rc.2`). No PowerShell 7 (`pwsh.exe`), Rust toolchain, or runtime C# compilation is required for a normal npm install. Both system notifications and the taskbar badge run on the machine hosting the DSH backend, so that backend must be the Windows machine; the browser or Desktop window you look at may be elsewhere only if the backend is on Windows.

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

Restart DSH Desktop after installation or an update. For DSH Web, use the profile that runs your Windows backend, for example `dsh plugin --profile web add @kesike/reminder-dsh`, then restart that backend.

### How the native helper is obtained

Notifications and the badge are shown by a small native Rust helper, `dsh-reminder-helper.exe` (Windows x64 only). It reaches your machine through one of these routes, in the order the plugin looks for it:

1. **`DSH_REMINDER_HELPER_PATH`** selects a trusted build. The plugin verifies the helper version and any adjacent SHA-256 file and rejects an invalid override. Without one, a source checkout prioritizes `native/target/release/dsh-reminder-helper.exe`. Mismatched versions are skipped.
2. **The `@kesike/reminder-dsh-win32-x64` optional subpackage** — declared under `optionalDependencies` at the same version (`0.2.10`) with `os: ["win32"]` and `cpu: ["x64"]`, so npm installs it automatically only on Windows x64 and skips it on other platforms.
3. **A download by `postinstall`** — if no helper is found at install time, the `postinstall` script downloads `dsh-reminder-helper-win32-x64.exe` and its `dsh-reminder-helper-win32-x64.exe.sha256` checksum file from the GitHub Release tagged `v<package version>` of `KeS1Ke/reminder-dsh`, verifies the SHA-256 digest, and only then writes the binary into the package's `bin/` folder. If the download fails at install time (for example, you are offline), installation still succeeds with a warning and the download is retried when the first reminder is sent; if the package folder is not writable at that point, the verified binary is cached under `%LOCALAPPDATA%\kesike-reminder-dsh\bin\<version>\` instead.

**Opting out of the download.** Set `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` in the environment of the install command to disable the automatic helper download:

```powershell
$env:REMINDER_DSH_SKIP_HELPER_DOWNLOAD = '1'
dsh plugin --profile desktop add @kesike/reminder-dsh
```

With the download disabled, a helper must come from the optional subpackage, `DSH_REMINDER_HELPER_PATH`, or a local build; otherwise notifications and the badge stay unavailable (the rest of DSH is unaffected).

**Residual supply-chain risk, stated plainly.** The SHA-256 check proves the downloaded binary matches the checksum file published in the same GitHub Release; it protects against a corrupted or truncated download and against a mismatched asset, but the checksum comes from the same release, so it does not protect against a compromised GitHub account or release. The helper executable is **not Authenticode code-signed**: Windows cannot show a verified publisher for it, and SmartScreen or antivirus software may warn about it. If that is not acceptable, disable the download as above, build the helper from source, and point `DSH_REMINDER_HELPER_PATH` at your build.

**GitHub source installs.** Installing with `github:KeS1Ke/reminder-dsh` in place of the npm package name gives you the source tree, which does not contain a prebuilt helper. If the optional helper package is unavailable, the `postinstall` download applies, using the version in the source `package.json` to pick the release tag, so it needs network access and a published release asset for that version. To avoid the download, build the helper on Windows x64 with `cargo build --release --manifest-path native/Cargo.toml` (the runtime then finds `native/target/release/dsh-reminder-helper.exe`), or set `DSH_REMINDER_HELPER_PATH` to your compiled binary.

### Non-Windows backends

This plugin only does something on a Windows x64 backend. On macOS, Linux, or Windows ARM64 there are no toasts, no taskbar badge, and no helper download. The settings entry may still be visible in the DSH web UI (the settings page is part of the browser client), but changing it has no reminder effect until the plugin runs in a Windows backend, and the custom-sound upload and session-open routes are unavailable there. Install the plugin into the profile whose backend runs on Windows.

## Choose what you see

Open **Settings → Notifications** in DSH.

| Setting | Default | What it controls |
| --- | --- | --- |
| Windows system notifications | On | Native completion, question and approval toasts |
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
- **Quick reply.** Send one reply per completion toast back to its original session for up to 24 hours while the original session and backend are available. When the 256-route limit is reached, all actions of the least recently used notification expire together.
- **Approval.** The toast shows the requesting tool and the approval reason. **Allow** grants the current request once and **Reject** declines it. The toast and the in-session card share the same pending approval.
- **Privacy on the lock screen.** Toast text is ordinary Windows notification content: the session title, the AI summary or excerpt, and for approvals the tool name and reason (which can contain file paths or command details) may be visible in banners, in Notification Center, and on the lock screen, depending on your Windows notification settings. If that is a concern, hide notification content on the lock screen or turn off notifications for the app in **Windows Settings → System → Notifications**, and consider disabling summaries.
- **Taskbar badge.** Completed turns increase the count while the target window is in the background. Bringing it to the foreground clears the count. Counts above 99 appear as `99+`. For DSH Web, leave the DSH tab selected in its browser window.

## Opening a session from a toast

Click the body of a completion or approval toast to request its original session. The backend keeps the latest click until the focused DSH interface acknowledges it. The helper clears the inherited Electron Node-mode environment variable so `dsh://open` starts Desktop in GUI mode.

Windows click delivery and foreground activation can still be intermittent. If DSH stays in the background or the session does not switch, open DSH and select the session named in the notification. Test with a fresh toast after upgrading or restarting. Existing toasts can outlive the backend and their local routes.

Windows manages banners and Notification Center. The plugin uses per-user notification identities and, when it finds DSH Desktop, per-user Start menu shortcuts. Interaction routes run through the native helper's COM activator (`toast-host`) over JSON-lines stdio.

## Multiple backends or profiles

Use one notification backend per Windows user when possible. Each instance derives notification identities and a COM activator from the installation, working directory and DSH environment. Identical environments can collide. Set a distinct, stable `REMINDER_DSH_INSTANCE_ID` per backend if needed. Separate instances can still show duplicates, share sounds or compete for the same taskbar badge. Old notification actions expire when their backend exits.

## Profile configuration and removal

Profile overrides use the `dsh-reminder` entry in `cordis.patch.yml` with separate `popup` and `taskbar` settings. See [example.patch.yml](https://github.com/KeS1Ke/reminder-dsh/blob/main/example.patch.yml). If you are migrating from `@kesike/dsh-taskbar-reminder`, remove that package and rename its `dsh-taskbar-reminder` entry while keeping its configuration. Remove a separate `dsh-winreminder` install if present to prevent duplicate notifications.

To remove this plugin, run `dsh plugin --profile desktop remove @kesike/reminder-dsh` with your actual profile name, remove any manual `dsh-reminder` override, and restart DSH. Repeat for every profile you installed it into. A helper downloaded into the package's `bin/` folder is removed together with the package.

Uninstalling does **not** automatically remove the per-user items the plugin registered with Windows. If no other profile or instance still uses the plugin, you can delete them manually:

- **Registry:** the keys `HKCU\Software\Classes\AppUserModelId\KeS1Ke.DSH[.2-.5]`, plus per-instance variants with an `.I<16hex>` suffix (e.g. `KeS1Ke.DSH.2.I0123456789abcdef`) — the JS host always derives a per-instance identity, so the suffixed keys are the ones actually created at runtime (display name, icon, activator, and shortcut target values).
- **Start menu shortcuts:** Under `%APPDATA%\Microsoft\Windows\Start Menu\Programs\DeepSeek Harness Notifications\`, each notification identity has its own subfolder containing `DeepSeek Harness.lnk`. This keeps instance and stack numbers out of the Windows banner. Created only when DSH Desktop is detected.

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

[CI](.github/workflows/test.yml) runs Node 24 and 26 on Ubuntu and Windows, browser tests on Linux, native tests and builds on Windows, and package checks. Before releasing, publish the matching helper subpackage, restore its exact optional dependency and refresh the lockfile. Tag checks reject a missing dependency. Attach the matching `dsh-reminder-helper-win32-x64.exe` and `.sha256` files to the GitHub Release.

Source and icon licensing are available in the [repository](https://github.com/KeS1Ke/reminder-dsh). The plugin is distributed under [MITNC-1.0](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE) (MIT + NO CLAUDE License — MIT-style permissive terms for everyone except Anthropic, PBC).
