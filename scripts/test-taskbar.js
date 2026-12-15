import { createTaskbarNotifier } from '../src/modules/taskbar/windows.js'

if (process.platform !== 'win32') {
  console.error('请在 Windows 桌面会话中运行任务栏测试。')
  process.exitCode = 1
} else {
  const notifier = createTaskbarNotifier({
    isEnabled: () => true,
    getWindowTitle: () => process.argv[2] ?? '',
    onError: error => { console.error(error.message); process.exitCode = 1 },
  })
  try {
    // notify() resolves once the count is submitted; keep the badge alive
    // briefly so it can be seen before disposing.
    await notifier.notify()
    console.log('任务栏角标已提交，15 秒后清除（聚焦目标窗口也会清除）。')
    await new Promise(resolve => setTimeout(resolve, 15_000))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
  finally { notifier.dispose() }
}
