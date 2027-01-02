# reminder-dsh

[英文版](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.md) · **简体中文**

[![npm](https://img.shields.io/npm/v/%40kesike%2Freminder-dsh?color=cb3837)](https://www.npmjs.com/package/@kesike/reminder-dsh) ![Windows x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4) [![MITNC-1.0](https://img.shields.io/badge/MITNC--1.0-555)](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)

让 DeepSeek Harness 在后台运行。任务完成、需要补充信息或等待审批时，Windows 会弹出通知，告诉你是哪个会话在等你。

## 收到通知后能做什么

| 场景 | 操作 |
| --- | --- |
| 主会话完成任务 | 查看简短总结，直接回复一次，把下一条指令发回原会话。 |
| 助手需要补充信息 | 预览第一个问题，点击通知回到会话作答。 |
| 工具请求审批 | 查看工具名和申请原因，选择仅允许这一次或拒绝。 |
| 同时运行多个任务 | 开启任务栏角标，在后台查看未读完成数。切回窗口后计数清零。 |

## 安装

DSH 后端需要运行在已登录的 Windows 10 或 11 x64 桌面会话中。支持 Node.js `^24.22.3 || >=26.13.1` 和 DSH `>=0.2.2-rc.1 <0.4.0`。

**桌面版**运行以下命令，然后重启 DSH。

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

**网页版**请在运行后端的 Windows 电脑上安装。若使用其他配置，将 `web` 换成对应的名称，然后重启后端。

```powershell
dsh plugin --profile web add @kesike/reminder-dsh
```

## 选择提醒方式

打开 **设置 → 通知**。默认开启系统通知、任务总结和提示音，任务栏角标默认关闭。

- **只看完成数量**：关闭系统通知，打开任务栏角标。适合共享屏幕时使用。
- **减少连续弹窗**：调大完成通知间隔，默认 10 秒。提问和审批仍会立即提醒。
- **使用自己的提示音**：上传不超过 5 秒的 WAV 或 MP3 文件，上传后立即生效。

修改开关或间隔后，点击页底的 **保存**。下一条通知就会采用新设置。

> 通知内容可能出现在锁屏上。AI 总结会把最终回复发给当前模型。关闭总结后，若会话没有可用标题，仍可能调用一次模型生成短标题。两项功能都可能产生费用。

[配置与卸载](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.zh-CN.md) · [许可协议](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
