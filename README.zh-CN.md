<h1 align="center">reminder-dsh</h1>

<p align="center">
  <strong>在 Windows 通知里回复 DeepSeek Harness、处理审批</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@kesike/reminder-dsh"><img src="https://img.shields.io/npm/v/%40kesike%2Freminder-dsh?color=cb3837" alt="npm" /></a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4" alt="Windows 10 / 11 x64" />
  <a href="https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE"><img src="https://img.shields.io/badge/MITNC--1.0-555" alt="MITNC-1.0" /></a>
</p>

<p align="center">
  <a href="README.md">英文版</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#通知能做什么">功能演示</a> · <a href="#快速安装">快速安装</a> · <a href="#提醒设置">提醒设置</a> · <a href="#常见问题">常见问题</a> · <a href="https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.zh-CN.md">完整指南</a>
</p>

![通知操作示意。任务完成后可直接回复，提问需回到会话，审批可当场允许或拒绝。](docs/notifications-zh.svg)

<p align="center"><sub>三种通知的操作示意，实际样式由 Windows 决定。</sub></p>

让 DeepSeek Harness（DSH）在后台跑测试，你可以继续写代码。任务完成时，从通知里发出下一条指令。[插件](https://github.com/KeS1Ke/reminder-dsh/blob/main/src/reminder.js)收到会话事件后，通过本机的 [Rust 辅助程序](https://github.com/KeS1Ke/reminder-dsh/blob/main/native/src/popup/toast.rs)调用 Windows 原生通知接口，提醒无需经过第三方推送服务。

## 通知能做什么

### 任务完成，直接追问

假设你让 DSH 检查登录页。收到「12 项测试全部通过」的总结后，在通知的输入框写下「补一条超时用例」，点击 **发送**。插件会先确认原会话仍然有效，再把指令发回跑测试的会话，即使你已经切换到别的窗口。

每条完成通知可回复一次，入口最长保留 24 小时。后端重启后，旧通知可能失效。想看完整测试结果，可以点击通知正文回到原会话。

### 遇到问题，回到原文

如果 DSH 需要你选择报表格式，通知会预览第一个问题。点击通知回到会话，查看选项并作答。即便前面还排着几条完成提醒，提问也无需等待它们的发送间隔。

### 工具请求审批，当场决定

通知会显示申请使用的工具和原因。确认后点击 **允许**，授权仅对本次请求生效。点击 **拒绝** 则驳回本次请求。需要核对命令或路径时，可以先回到 DSH 查看审批卡片。两处对应[同一个请求](https://github.com/KeS1Ke/reminder-dsh/blob/main/src/modules/popup/approval.js)，在会话里处理后，旧通知就无法再次授权。

## 快速安装

需要在已登录的 **Windows 10 或 11 x64** 桌面上运行 DSH 后端。通知和角标出现在后端所在的电脑上。

- Node.js `^24.22.3 || >=26.13.1`
- DeepSeek Harness `>=0.2.2-rc.1 <0.4.0`

**桌面版**

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

完全退出并重新打开 DSH 桌面版。

<details>
<summary><strong>网页版安装</strong></summary>

在运行后端的 Windows 电脑上执行以下命令。如果配置名称不同，请将 `web` 换成实际名称，然后重启后端。

```powershell
dsh plugin --profile web add @kesike/reminder-dsh
```

</details>

安装时，npm 通常会一并安装原生辅助程序。若本机缺少可用版本，插件会从对应的 GitHub 发布页下载并核对 SHA-256 校验值。程序未签名，你也可以[关闭自动下载并自行编译](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.zh-CN.md#如何获取原生辅助程序)。

### 试发第一条通知

1. 打开 **设置 → 通知提醒**，确认已开启 **Windows 系统通知**。
2. 新建一个主会话，发送「17 加 25 等于多少？只回复数字。」并切到其他窗口。
3. 等本轮结束，在完成通知里回复「再加 8」。回到原会话，检查是否收到了这条追问。

## 提醒设置

<p align="center">
  <img src="docs/settings-zh.png" width="600" alt="通知与角标设置面板预览，显示默认通知间隔、任务总结、提示音及任务栏角标开关" />
</p>

**同时跑多个任务**

开启 **Windows 任务栏完成角标**。窗口在后台时，角标累加未读完成数，超过 99 显示 `99+`。切回目标窗口后计数清零。共享屏幕时，可以单独保留角标并关闭系统通知。

**减少连续弹窗**

完成通知默认至少间隔 10 秒，可调整为 1 到 300 秒。提问和审批不受这个间隔限制。横幅在屏幕上停留多久由 Windows 控制。

**选择通知里显示的内容**

默认开启的任务总结会把最终文字回复发给当前会话模型，生成最多三行中文摘要。插件跳过推理和工具调用记录，长回复只取首尾各 6,000 个字符。总结失败或超时时，通知改为显示回复摘录。

关闭总结后，如果 DSH 使用备用标题，插件仍可能把首条提问第一行的前 300 个字符发给模型生成短标题，每个活跃会话最多一次。两种调用都可能产生费用。手动命名的会话会保留原来的标题。

> 如果会话内容、命令或文件路径不适合出现在锁屏上，可在 **Windows 设置 → 系统 → 通知** 中隐藏锁屏通知内容。

**换一段提示音**

上传不超过 5 秒的 WAV 或 MP3 文件，下一条通知就会使用新声音。也可以随时恢复默认叮声。开关和间隔改完要点 **保存**，上传音效立即生效。

## 常见问题

<details>
<summary><strong>为什么有些任务结束后没有提醒？</strong></summary>

只有主会话成功完成一轮并回到空闲状态才会发出完成提醒。子会话、失败或取消的任务以及重新打开的历史记录都不会触发。若连新任务也没有提醒，请检查后端所在电脑的 Windows 通知权限和勿扰模式。

</details>

<details>
<summary><strong>点击通知后没有跳回原会话怎么办？</strong></summary>

按通知里的标题找到原会话。更新或重启后端后，旧通知的交互入口可能失效，请用新任务生成的通知重试。

</details>

<details>
<summary><strong>网页版为什么没有显示任务栏角标？</strong></summary>

让 DSH 标签页保持为该浏览器窗口的当前标签页，再切换到另一个窗口。若有多个窗口标题相似，在设置中填写一段能唯一识别目标窗口的标题文字。

</details>

---

[配置与卸载](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.zh-CN.md) · [更新日志](https://github.com/KeS1Ke/reminder-dsh/blob/main/CHANGELOG.zh-CN.md) · [反馈问题](https://github.com/KeS1Ke/reminder-dsh/issues) · [许可协议](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
