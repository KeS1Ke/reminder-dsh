# reminder-dsh

[英文版](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.md) · **简体中文**

在 Windows 上接收 DeepSeek Harness 的任务完成、提问和审批通知。可直接回复、处理审批，或用任务栏角标查看未读数量。

## 安装

后端需运行在 Windows 10 或 11 的 x64 桌面环境，使用 Node.js `^24.22.3 || >=26.13.1` 和 DSH `>=0.2.2-rc.1 <0.4.0`。

```powershell
dsh plugin --profile desktop add @kesike/reminder-dsh
```

重启 DSH 桌面版，在 **设置 → 通知** 中选择提醒方式。网页版请把 `desktop` 换成后端使用的配置名。

> 通知预览可能出现在锁屏上。生成标题和总结可能产生模型费用。关闭总结后，备用标题仍可能触发一次模型调用。

[设置与卸载](https://github.com/KeS1Ke/reminder-dsh/blob/main/GUIDE.zh-CN.md) · [npm](https://www.npmjs.com/package/@kesike/reminder-dsh) · [许可协议](https://github.com/KeS1Ke/reminder-dsh/blob/main/LICENSE)
