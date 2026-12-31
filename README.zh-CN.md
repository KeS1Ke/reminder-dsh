# reminder-dsh

[English](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.md) | **简体中文** · [npm](https://www.npmjs.com/package/@kesike/reminder-dsh) · [Releases](https://github.com/KeS1Ke/reminder-dsh/releases)

在 Windows 上接收 DeepSeek Harness（DSH）的完成提醒、待回答问题和审批请求。通知带有会话标题，支持可选 AI 总结、直接回复原会话或处理当前审批；需要安静一点时，也可以单独使用任务栏角标，查看还有多少完成提醒未读。打开 **设置 → 通知** 即可配置。

开启 Windows 通知后，若会话使用 DSH 备用标题，插件会调用当前模型生成仅用于通知的短标题。每个活跃会话最多调用一次，输入为首条提问第一行的前 300 个字符，可能产生少量费用。此功能独立于任务总结开关。AI 标题最多约 18 个汉字，手动命名保持原样。审批和提问不等待生成，必要时立即显示最多两行的原文预览，锁屏上也可能显示。

## 0.2.10 更新内容

- 较长的备用标题预览可自动换行，最多显示两行。提问和审批仍立即提醒。
- AI 通知标题的生成预算提高到 2048 个 token，超时延长至 15 秒，显示长度仍限制在约 18 个汉字。

## 0.2.9 更新内容

- Windows 通知标题支持两行显示，原有换行会合并为空格。DSH 备用标题被截短时，插件会尝试生成保留任务动作和产品名的 AI 短标题。

## 0.2.8 更新内容

- 主包、`@kesike/reminder-dsh-win32-x64` 子包与原生 helper 版本号统一升至 `0.2.8`，使 npm 发布包与仓库最新的 `MITNC-1.0` 许可证保持一致。

## 0.2.7 更新内容

- 修复 DSH 提问时缺少 Windows 通知的问题。启用系统通知后，待回答请求会立即显示首个问题的摘要和问题总数（多题时）。点击通知回到原会话作答，选项和提交操作保留在 DSH 内。问题文字可能出现在锁屏上。
- 直接点击“发送”回复，插件不再拦截键盘。修复中文路径、角标启动时丢失连续更新、旧版辅助程序误加载和通知跳转失败后的确认问题。
- 每个会话仅保留最新一条等待发送的完成提醒。最多等待 64 条，超过时淘汰最早的一条，等待 10 分钟后过期。提问、审批和已提交的通知独立处理。关闭总结后，尚未提交的完成通知只显示标题。
- Windows x64 会自动安装同版本的 0.2.7 辅助程序。

## 0.2.6 更新内容

- 主包、helper 子包 `@kesike/reminder-dsh-win32-x64` 与原生 helper 的版本号统一为 0.2.6。
- helper 默认通过 `optionalDependencies` 中的 `@kesike/reminder-dsh-win32-x64` 子包在 Windows x64 上自动安装，禁用可选依赖或未安装子包时由 `postinstall` 从对应版本的 GitHub Release 下载并校验 SHA-256（见下文「原生 helper 如何获得」）。
- 通知的回复、审批、打开会话等激活路由带有实例标识，点击只会被发送该通知的后端实例处理。同一 Windows 用户同时启用多个后端/profile 仍不完全受支持，见下文「多后端 / 多 profile」。
- 卸载后残留的当前用户注册表项、开始菜单快捷方式、缓存与自定义音效目录，以及手动清理方法，见下文「配置文件与卸载」。

## 安装或更新

需要 Windows 10/11 **x64** 本机交互式桌面会话、Node.js `^24.22.3 || >=26.13.1` 和 DSH `>=0.2.2-rc.1 <0.4.0`（已在 DSH `0.3.0-rc.2` 上验证）。通过 npm 正常安装无需 PowerShell 7（`pwsh.exe`）、Rust 工具链或运行时编译 C#。系统通知和任务栏角标都出现在运行 DSH 后端的机器上，所以后端必须在 Windows 上；浏览器或桌面窗口可以在别处，但后端不行。

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

安装或更新后完全退出并重新打开 DSH Desktop。Web 版请使用实际运行 Windows 后端的 profile，例如 `dsh plugin --profile web add @kesike/reminder-dsh`，然后重启该后端。

### 原生 helper 如何获得

通知和角标由一个小型 Rust 原生辅助程序 `dsh-reminder-helper.exe` 显示（仅 Windows x64）。插件按以下顺序查找它：

1. **`DSH_REMINDER_HELPER_PATH`** 指向的可信构建优先。插件会检查程序版本和已有的 SHA-256 校验文件，指定程序无效时直接报错。未指定时，源码工作区优先检查 `native/target/release/dsh-reminder-helper.exe`，其他候选项会跳过版本不匹配的程序。
2. **`@kesike/reminder-dsh-win32-x64` 可选子包**：已在 `optionalDependencies` 中以相同版本（`0.2.10`）声明，且声明了 `os: ["win32"]` 和 `cpu: ["x64"]`，npm 只在 Windows x64 上自动安装、其他平台自动跳过。
3. **`postinstall` 下载**：安装时找不到 helper 时，`postinstall` 脚本会从 `KeS1Ke/reminder-dsh` 的 `v<包版本>` GitHub Release 下载 `dsh-reminder-helper-win32-x64.exe` 及其 `dsh-reminder-helper-win32-x64.exe.sha256` 校验文件，校验 SHA-256 通过后才写入包内的 `bin/` 目录。如果安装时下载失败（例如离线），安装仍会成功并给出警告，首次发送提醒时会重试下载；若届时包目录不可写，校验通过的二进制会改存到缓存目录 `%LOCALAPPDATA%\kesike-reminder-dsh\bin\<版本>\`。

**关闭自动下载。** 在安装命令的环境中设置 `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` 即可禁用自动下载 helper：

```powershell
$env:REMINDER_DSH_SKIP_HELPER_DOWNLOAD = '1'
dsh plugin --profile desktop add @kesike/reminder-dsh
```

禁用下载后，helper 必须来自可选子包、`DSH_REMINDER_HELPER_PATH` 或本地构建；否则通知和角标不可用（DSH 其他功能不受影响）。

**供应链残余风险，如实说明。** SHA-256 校验能证明下载到的二进制与同一 GitHub Release 中发布的校验文件一致，可防下载损坏、截断或资产不匹配；但校验文件与二进制来自同一个 Release，因此防不了 GitHub 账号或 Release 本身被攻破。helper 可执行文件**没有 Authenticode 代码签名**：Windows 无法显示其已验证的发布者，SmartScreen 或杀毒软件可能会对它发出警告。如果不能接受这一点，请按上文禁用下载、从源码自行编译 helper，并用 `DSH_REMINDER_HELPER_PATH` 指向你的构建。

**GitHub 源码安装。** 把命令里的包名换成 `github:KeS1Ke/reminder-dsh` 得到的是源码树，其中不包含预编译 helper。若可选子包不可用，则通过 `postinstall` 下载，并按源码 `package.json` 的版本号选择 Release 标签，因此需要网络，且该版本必须已发布对应的 Release 资产。不想下载的话，请在 Windows x64 上执行 `cargo build --release --manifest-path native/Cargo.toml` 编译（运行时会查找 `native/target/release/dsh-reminder-helper.exe`），或通过 `DSH_REMINDER_HELPER_PATH` 指定编译后的 `dsh-reminder-helper.exe`。

### 非 Windows 后端

本插件只在 Windows x64 后端上生效。在 macOS、Linux 或 Windows ARM64 上不会有通知和任务栏角标，也不会下载 helper。DSH Web 界面里仍可能看到设置入口（设置页属于浏览器客户端），但在那里修改设置对提醒没有效果，直到插件运行在 Windows 后端上；自定义音效上传和会话跳转路由在非 Windows 后端上也不可用。请把插件安装到后端运行在 Windows 上的 profile。

## 设置提醒方式

打开 DSH 的 **设置 → 通知**。

| 设置 | 默认值 | 用途 |
| --- | --- | --- |
| Windows 系统通知 | 开启 | 接收主会话完成、待回答问题和人工审批的原生通知 |
| 在通知中显示任务总结 | 开启 | 在完成通知正文中加入简短 AI 总结；关闭后仅显示会话标题，并跳过总结的模型调用 |
| 弹窗提示音 | 开启 | 弹窗出现时播放约 1 秒的默认叮声，或上传最长 5 秒的 wav / mp3；关闭后通知声音交由 Windows 及其系统设置处理 |
| 通知发送间隔 | 10 秒 | 两条完成通知提交给 Windows 的最短间隔，可设 1–300 秒；提问和审批通知不受该间隔延迟 |
| Windows 任务栏完成角标 | 关闭 | 在目标窗口的任务栏图标上显示未查看完成数 |
| 目标窗口标题包含 | 空 | 自动识别 DSH 窗口，或填写能唯一匹配的标题文字 |

页面上的所有字段——开关、发送间隔、窗口标题，以及高级设置（备用标题与正文、总结字数、总结超时）——统一暂存，点击页底唯一的 **保存** 一次应用，点击 **取消** 丢弃全部未保存修改，没有各字段单独的保存按钮。唯一例外是自定义音效：上传或恢复默认立即生效，无需点击 **保存**。保存后的设置对后续通知立即生效，无需重启插件。

## 完成、回复和审批

- **完成通知**使用会话标题，取不到标题时用配置的备用标题。主会话正常结束并进入空闲才触发。子会话、失败或取消的轮次以及恢复历史会话均不触发完成提醒。多个完成事件按顺序提交。
- **同时出现的多条弹窗**会轮流使用插件自己的 5 个通知身份（`KeS1Ke.DSH` 到 `KeS1Ke.DSH.5`）。Windows 因此把新弹窗叠在仍显示的旧弹窗上方，而不是顶掉旧弹窗；5 个身份都占用后再来一条会复用其中一个身份，可能顶掉该身份较旧的横幅。注册这些身份会写入当前用户的注册表项，检测到 DSH Desktop 时还会创建当前用户的开始菜单快捷方式，具体清单见卸载一节。自定义音效保存在 `%LOCALAPPDATA%\KeS1Ke\reminder-dsh\`，不在 Windows 系统音效目录中。
- **AI 任务总结**使用会话当前模型，对最后一轮的最终文字回复生成约 3 行的中文总结，因此最终回复会发送给该模型服务商，并可能产生额外模型用量。总结失败或超时（默认 15 秒，可在高级设置中设为 1–60 秒）时，通知改用带提示的最终回复摘录兜底，不再继续等待。关闭总结后跳过这次模型调用。
- **快速回复**把消息送回发出该通知的会话。每条完成通知可回复一次，入口最长保留 24 小时，使用时原会话及后端须仍可用。交互路由上限为 256 条，超限时会按整条通知淘汰最久未使用的入口。
- **人工审批**在通知正文中显示申请工具和原因。「允许」仅授予本次请求一次，「拒绝」驳回本次请求。通知按钮与会话内审批卡片处理的是同一个待决请求。
- **锁屏隐私提示。** 通知文字就是普通的 Windows 通知内容：会话标题、AI 总结或摘录，以及审批的工具名和原因（其中可能包含文件路径或命令细节），都可能出现在横幅、通知中心和锁屏上，取决于你的 Windows 通知设置。如有顾虑，请在 **Windows 设置 → 系统 → 通知** 中隐藏锁屏通知内容或关闭该应用的通知，并考虑关闭任务总结。
- **任务栏角标**在目标窗口位于后台时累加未查看完成数。切回目标窗口后清零，超过 99 显示 `99+`。使用 Web 版时，请让 DSH 标签页保持为该浏览器窗口的当前标签页。

## 点击通知返回会话

点击完成或审批通知正文会请求打开原会话。后端保留最近一次点击，等前台 DSH 界面确认接收。通知激活器会清除继承的 Electron Node 模式变量，确保 `dsh://open` 以 GUI 模式启动桌面版。

实际点击仍可能遇到 Windows 回调未送达或窗口未置前。如果没有跳转，请打开 DSH，按通知显示的会话标题找到原会话。更新或重启后请使用新生成的通知，旧通知的跳转和交互入口可能随原后端退出而失效。

横幅和通知中心由 Windows 管理。插件使用当前用户的通知身份，检测到 DSH Desktop 时会创建当前用户的开始菜单快捷方式。通知交互通过原生辅助程序的 COM 激活器（`toast-host`）经由标准输入输出 JSON 行协议交给插件后端。

## 多后端 / 多 profile

推荐同一 Windows 用户只在一个后端启用提醒。插件按安装位置、工作目录及 DSH 环境派生实例标识，分别注册通知身份和 COM 激活器。相同环境可能得到相同标识，可为每个后端设置不同且稳定的 `REMINDER_DSH_INSTANCE_ID`。不同实例仍可能重复提醒、共用音效或争用同一窗口的角标。后端退出后旧通知的交互会失效。

## 配置文件与卸载

在当前 profile 的 `cordis.patch.yml` 中使用 `dsh-reminder` 条目，分开配置 `popup` 和 `taskbar`。参见 [配置示例](https://github.com/KeS1Ke/reminder-dsh/blob/main/example.patch.yml)。从 `@kesike/dsh-taskbar-reminder` 迁移时，先卸载旧包，将 `dsh-taskbar-reminder` 条目改为 `dsh-reminder` 并保留原配置。如还安装了独立的 `dsh-winreminder`，请移除旧插件以避免重复提醒。

卸载时运行 `dsh plugin --profile desktop remove @kesike/reminder-dsh`，将 `desktop` 替换为实际 profile，移除手工添加的 `dsh-reminder` 配置覆盖，然后重启 DSH。每个安装过的 profile 都要重复一遍。下载到包内 `bin/` 目录的 helper 会随包一同删除。

卸载**不会**自动删除插件向 Windows 注册的当前用户项目。如果已没有其他 profile 或实例在使用本插件，可以手动删除：

- **注册表：** `HKCU\Software\Classes\AppUserModelId\KeS1Ke.DSH[.2-.5]`，以及带 `.I<16位十六进制>` 后缀的按实例变体（例如 `KeS1Ke.DSH.2.I0123456789abcdef`）——JS 宿主总是派生按实例身份，运行时实际创建的是带后缀的项（显示名、图标、激活器和快捷方式目标等值）。
- **开始菜单快捷方式：** 仅在检测到 DSH Desktop 时创建。每个通知身份在 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\DeepSeek Harness Notifications\` 下使用独立子目录，快捷方式统一命名为 `DeepSeek Harness.lnk`，避免横幅显示实例编号或堆叠序号。

helper 本身可以删除这些注册表项和快捷方式——`--cleanup --all` 会枚举全部按实例身份（推荐，因为派生的实例 ID 无法手工得知）；单独 `--cleanup` 只删旧版项，或 `REMINDER_DSH_INSTANCE_ID` 指定的实例（归一化方式与 JS 宿主一致）：
- **helper 缓存：** `%LOCALAPPDATA%\kesike-reminder-dsh\`，其中 `bin\<版本>\` 下存放下载的 helper 二进制。
- **自定义音效：** `%LOCALAPPDATA%\KeS1Ke\reminder-dsh\`，其中存放上传的 `notification-sound.wav` 或 `notification-sound.mp3`。

```powershell
# 指向任意一份 helper（包内 bin/、缓存或自行编译的版本）：
& "$env:LOCALAPPDATA\kesike-reminder-dsh\bin\<版本>\dsh-reminder-helper.exe" --cleanup --all
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\kesike-reminder-dsh", "$env:LOCALAPPDATA\KeS1Ke\reminder-dsh" -ErrorAction SilentlyContinue
```

也可以顺手清掉通知中心里以及 **Windows 设置 → 系统 → 通知** 中该应用的条目。插件仍在安装状态时删除注册表项或快捷方式无害但没有意义：下次发送通知时它们会被重新创建。

## 开发验证

```powershell
cargo test --locked --manifest-path native/Cargo.toml
cargo build --release --locked --manifest-path native/Cargo.toml
npm ci --ignore-scripts
npm test
npm run test:settings-ui
npm pack --dry-run
```

在 Windows 上用 `npm run test:popup` 发送测试通知，或用 `npm run test:taskbar -- "窗口标题"` 检查角标。可通过 `DSH_REMINDER_HELPER_PATH` 指定自定义的 `dsh-reminder-helper.exe`，设置页浏览器测试可通过 `CHROMIUM_PATH` 指定 Chromium。`npm ci --ignore-scripts` 会跳过 `postinstall` 的 helper 下载，开发时请使用本地编译的 helper。

设置页浏览器测试用 esbuild（仅该测试使用的 devDependency，不是运行时依赖）在内存中打包 React 和 `react-dom/client`，因为 React 19 不再提供 UMD 构建。

CI 在 Ubuntu 和 Windows 上运行 Node 24、26 测试，Linux 运行设置页测试，Windows 测试并构建 Rust 程序。打包检查见 [.github/workflows/test.yml](.github/workflows/test.yml)。发布前先发布同版本 helper 子包，再恢复主包的精确可选依赖并更新锁文件。标签检查会拒绝缺少依赖的版本。GitHub Release 还需附带匹配的 `dsh-reminder-helper-win32-x64.exe` 和 `.sha256` 校验文件。

插件代码采用 [MITNC-1.0](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)（MIT + NO CLAUDE License，除 Anthropic, PBC 外按 MIT 宽松条款授权）。图标来源及许可见 [资源说明](https://github.com/KeS1Ke/reminder-dsh/blob/main/assets/README.md)。
