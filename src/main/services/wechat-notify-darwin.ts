import type {
  WechatNotifyAdapterCallbacks,
  WechatNotifyAdapterStatus,
  WechatNotifyPlatformAdapter
} from './wechat-notify-adapter'

/**
 * macOS WeChat Notification Listener Adapter (Placeholder Stub)
 *
 * 所有跨平台 IPC、Preload、配置持久化、隐私脱敏、去重、事件总线与曼波气泡/动作联动
 * 均已由 `wechat-notify-service.ts` 统一托管。
 *
 * 后续补充 macOS 端实现时，只需在本文件内填充以下方法：
 * 1. `discoverSources()`: 探测本机 `/Applications/WeChat.app` 及通知标识
 * 2. `start(callbacks)`: 监听 macOS 微信通知（如 Notification Center / Accessibility 等合规方式），
 *    收到消息后调用 `callbacks.onWechatMessage({ appId: 'com.tencent.xinWeChat', sender, body })`
 *    即可自动复用曼波气泡、隐私模式、去重与动画联动
 * 3. `activateWechat()`: 唤起 macOS 微信主窗口（如 `open -a WeChat` / AppleScript）
 * 4. 完成后将 `getStatus().supported` 改为 `true` 即可在设置面板自动启用开关
 */
export function createDarwinWechatNotifyAdapter(): WechatNotifyPlatformAdapter {
  let _callbacks: WechatNotifyAdapterCallbacks | null = null

  return {
    platform: 'darwin',

    getStatus(): WechatNotifyAdapterStatus {
      return {
        platform: 'darwin',
        supported: false,
        dbAvailable: false,
        running: false,
        detectedWechatAumids: [],
        detectedWechatExe: null
      }
    },

    async discoverSources(): Promise<void> {
      // TODO(macOS): 探测本机 WeChat.app 路径与通知通道
    },

    start(callbacks: WechatNotifyAdapterCallbacks): void {
      _callbacks = callbacks
      // TODO(macOS): 启动 macOS 微信消息通知监听，收到消息时调用 _callbacks.onWechatMessage(...)
      void _callbacks
    },

    stop(): void {
      // TODO(macOS): 停止 macOS 监听进程/定时器
    },

    async activateWechat(): Promise<{ ok: boolean; error?: string }> {
      // TODO(macOS): 实现唤起 macOS 微信窗口（例如 execFile('open', ['-a', 'WeChat'])）
      return {
        ok: false,
        error: 'macOS 微信监听与唤起暂未实现（预留入口：src/main/services/wechat-notify-darwin.ts）'
      }
    },

    dispose(): void {
      _callbacks = null
    }
  }
}
