export type PlatformEventMap = {
  'clipboard:captured': {
    id: string
    kind: string
    text?: string
    preview: string
    filePaths?: string[]
  }
  'fs:file-added': {
    ruleId: string
    dirPath: string
    filePath: string
    fileName: string
    ext: string
  }
  'cron:tick': {
    timestamp: number
  }
  'app:startup': {
    timestamp: number
  }
  'wechat:notification': {
    appId: string
    sender: string
    body: string
    privacyMode: string
    timestamp: number
  }
}

type Listener<T> = (payload: T) => void

class PlatformEventBus {
  private listeners = new Map<keyof PlatformEventMap, Set<Listener<unknown>>>()

  public on<K extends keyof PlatformEventMap>(
    topic: K,
    listener: Listener<PlatformEventMap[K]>
  ): () => void {
    let set = this.listeners.get(topic)
    if (!set) {
      set = new Set()
      this.listeners.set(topic, set)
    }
    const wrapped = listener as Listener<unknown>
    set.add(wrapped)
    return () => {
      set?.delete(wrapped)
    }
  }

  public emit<K extends keyof PlatformEventMap>(topic: K, payload: PlatformEventMap[K]): void {
    const set = this.listeners.get(topic)
    if (!set || set.size === 0) return
    for (const fn of Array.from(set)) {
      try {
        fn(payload)
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }
}

export const platformEventBus = new PlatformEventBus()
