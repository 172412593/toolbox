export interface WechatRawNotificationEvent {
  appId: string
  order?: number
  id?: number
  sender: string
  body: string
}

export interface WechatNotifyAdapterCallbacks {
  getExtraAppIds: () => string[]
  onWechatMessage: (event: WechatRawNotificationEvent) => void
  onObservedApp: (appId: string, matchedWechat: boolean) => void
  onStateChanged: () => void
}

export interface WechatNotifyAdapterStatus {
  platform: NodeJS.Platform
  supported: boolean
  dbAvailable: boolean
  running: boolean
  detectedWechatAumids: string[]
  detectedWechatExe: string | null
  lastError?: string
}

export interface WechatNotifyPlatformAdapter {
  readonly platform: NodeJS.Platform
  getStatus(): WechatNotifyAdapterStatus
  discoverSources(): Promise<void>
  start(callbacks: WechatNotifyAdapterCallbacks): void
  stop(): void
  activateWechat(): Promise<{ ok: boolean; error?: string }>
  dispose(): void
}
