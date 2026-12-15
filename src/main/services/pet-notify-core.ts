import type {
  PetAnimState,
  PetBubbleAction,
  PetBubbleActionKind,
  PetBubbleState,
  PetExpressionId,
  PetNotificationTone,
  PetNotifyRequest,
  PetNotifyResult
} from '@shared/types'

export const PET_NOTIFY_MAX_QUEUE = 5
export const PET_NOTIFY_RATE_LIMIT_MS = 2500
export const PET_NOTIFY_MIN_DWELL_MS = 2200

const VALID_TONES = new Set<PetNotificationTone>(['info', 'success', 'warning', 'error', 'message'])
const VALID_EXPRESSIONS = new Set<PetExpressionId>([
  'normal',
  'smile',
  'happy',
  'starry',
  'shy',
  'surprised',
  'sleepy',
  'thinking',
  'smug',
  'sad',
  'cry',
  'dizzy',
  'deadpan'
])
const SAFE_REACTION_ANIMS = new Set<PetAnimState>([
  'wave',
  'jump',
  'victory',
  'thinking',
  'hurt',
  'talking'
])
const VALID_ACTION_KINDS = new Set<PetBubbleActionKind>([
  'plugin-action',
  'open-plugin',
  'open-path',
  'show-in-folder',
  'open-url',
  'dismiss'
])

export interface ToneReaction {
  expression: PetExpressionId
  anim?: PetAnimState
  expressionDurationMs: number
}

export function normalizeTone(raw: unknown): PetNotificationTone {
  return typeof raw === 'string' && VALID_TONES.has(raw as PetNotificationTone)
    ? (raw as PetNotificationTone)
    : 'info'
}

export function resolveToneReaction(
  tone: PetNotificationTone,
  explicitExpression?: PetExpressionId,
  explicitAnim?: PetAnimState
): ToneReaction {
  let expression: PetExpressionId = 'normal'
  let anim: PetAnimState | undefined

  switch (tone) {
    case 'success':
      expression = 'happy'
      anim = 'victory'
      break
    case 'warning':
      expression = 'thinking'
      anim = 'thinking'
      break
    case 'error':
      expression = 'sad'
      anim = 'hurt'
      break
    case 'message':
      expression = 'smile'
      anim = 'wave'
      break
    case 'info':
    default:
      expression = 'normal'
      anim = undefined
      break
  }

  if (explicitExpression && VALID_EXPRESSIONS.has(explicitExpression)) {
    expression = explicitExpression
  }
  if (explicitAnim && SAFE_REACTION_ANIMS.has(explicitAnim)) {
    anim = explicitAnim
  }

  return {
    expression,
    anim,
    expressionDurationMs: tone === 'error' ? 5200 : 4200
  }
}

export function sanitizeBubbleActions(
  rawActions: PetBubbleAction[] | undefined,
  defaultPluginId?: string
): PetBubbleAction[] | undefined {
  if (!Array.isArray(rawActions) || rawActions.length === 0) return undefined
  const out: PetBubbleAction[] = []
  const seen = new Set<string>()

  for (let i = 0; i < rawActions.length && out.length < 2; i++) {
    const raw = rawActions[i]
    if (!raw || typeof raw !== 'object') continue
    const label = String(raw.label || '').trim().slice(0, 18)
    if (!label) continue
    const id = String(raw.id || `act_${i}`).trim().slice(0, 48)
    if (!id || seen.has(id)) continue
    seen.add(id)

    const kind: PetBubbleActionKind =
      raw.kind && VALID_ACTION_KINDS.has(raw.kind) ? raw.kind : 'plugin-action'

    const url = typeof raw.url === 'string' ? raw.url.trim() : undefined
    if (kind === 'open-url' && (!url || !/^https?:\/\//i.test(url))) {
      continue
    }
    const targetPath = typeof raw.targetPath === 'string' ? raw.targetPath.trim() : undefined
    if ((kind === 'open-path' || kind === 'show-in-folder') && !targetPath) {
      continue
    }

    const pluginId =
      typeof raw.pluginId === 'string' && raw.pluginId.trim()
        ? raw.pluginId.trim()
        : defaultPluginId

    out.push({
      id,
      label,
      kind,
      pluginId,
      actionId: typeof raw.actionId === 'string' && raw.actionId.trim() ? raw.actionId.trim() : id,
      payload:
        raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
          ? raw.payload
          : undefined,
      targetPath,
      url,
      primary: Boolean(raw.primary ?? i === 0),
      focusWindow: raw.focusWindow === false ? false : true
    })
  }

  return out.length > 0 ? out : undefined
}

export function applyPrivacyMask(input: {
  title?: string
  text: string
  sourcePluginName?: string
  tone: PetNotificationTone
  sensitive: boolean
  privacyMode: boolean
  collapsedCount: number
}): { title?: string; text: string } {
  if (!input.privacyMode || (!input.sensitive && input.tone !== 'message')) {
    return { title: input.title, text: input.text }
  }
  const source = input.sourcePluginName || '插件'
  return {
    title: `${source} · 新消息`,
    text:
      input.collapsedCount > 1
        ? `收到 ${input.collapsedCount} 条新消息（隐私模式已隐藏正文）`
        : '收到一条新消息（隐私模式已隐藏正文）'
  }
}

export interface QueuedPetNotification {
  id: number
  pluginId?: string
  pluginName?: string
  title?: string
  text: string
  tone: PetNotificationTone
  durationMs: number
  expression?: PetExpressionId
  anim?: PetAnimState
  collapseKey?: string
  collapsedCount: number
  priority: 'normal' | 'high'
  sensitive: boolean
  actions?: PetBubbleAction[]
  createdAt: number
  shownAt?: number
}

export interface PetNotifyEnqueueContext {
  now: number
  petWindowReady: boolean
  chatOpen: boolean
  pluginNotificationsEnabled: boolean
  privacyMode: boolean
  mutedPlugins: readonly string[]
}

export interface ActivePetDisplayPayload {
  bubble: PetBubbleState
  durationMs: number
  reaction: ToneReaction
}

export interface PetNotifyEnqueueOutcome {
  result: PetNotifyResult
  display?: ActivePetDisplayPayload
  updatedActiveBubble?: PetBubbleState
  fallbackNotification?: {
    title: string
    body: string
    pluginId?: string
    action?: PetBubbleAction
  }
}

function clampDuration(raw: unknown, hasActions: boolean): number {
  const fallback = hasActions ? 7000 : 5200
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback
  return Math.max(1800, Math.min(30000, n))
}

export class PetNotificationQueue {
  private seq = 0
  private active: QueuedPetNotification | null = null
  private queue: QueuedPetNotification[] = []
  private lastPluginNotifyAt = new Map<string, number>()

  public toBubbleState(item: QueuedPetNotification, privacyMode: boolean): PetBubbleState {
    const masked = applyPrivacyMask({
      title: item.title,
      text: item.text,
      sourcePluginName: item.pluginName,
      tone: item.tone,
      sensitive: item.sensitive,
      privacyMode,
      collapsedCount: item.collapsedCount
    })
    return {
      id: item.id,
      title: masked.title,
      text: masked.text,
      sourcePluginId: item.pluginId,
      sourcePluginName: item.pluginName,
      tone: item.tone,
      collapsedCount: item.collapsedCount > 1 ? item.collapsedCount : undefined,
      queuePending: this.queue.length > 0 ? this.queue.length : undefined,
      actions: item.actions
    }
  }

  public getActiveBubble(privacyMode: boolean): PetBubbleState | null {
    return this.active ? this.toBubbleState(this.active, privacyMode) : null
  }

  public getPendingCount(): number {
    return this.queue.length
  }

  public findActiveAction(bubbleId: number, actionId: string): PetBubbleAction | null {
    if (!this.active || this.active.id !== bubbleId) return null
    return this.active.actions?.find((a) => a.id === actionId) ?? null
  }

  public clear(): void {
    this.active = null
    this.queue = []
  }

  public advance(now: number, privacyMode: boolean): ActivePetDisplayPayload | null {
    const next = this.queue.shift() ?? null
    this.active = next
    if (!next) return null
    next.shownAt = now
    return {
      bubble: this.toBubbleState(next, privacyMode),
      durationMs: next.durationMs,
      reaction: resolveToneReaction(next.tone, next.expression, next.anim)
    }
  }

  public enqueue(req: PetNotifyRequest, ctx: PetNotifyEnqueueContext): PetNotifyEnqueueOutcome {
    const text = String(req.text || '').trim().slice(0, 420)
    if (!text) {
      return {
        result: { ok: false, delivery: 'suppressed', reason: 'empty-text' }
      }
    }

    const pluginId = typeof req.pluginId === 'string' && req.pluginId.trim() ? req.pluginId.trim() : undefined
    const pluginName =
      typeof req.pluginName === 'string' && req.pluginName.trim()
        ? req.pluginName.trim().slice(0, 32)
        : undefined
    const title =
      typeof req.title === 'string' && req.title.trim() ? req.title.trim().slice(0, 64) : undefined
    const tone = normalizeTone(req.tone)
    const priority: 'normal' | 'high' = req.priority === 'high' ? 'high' : 'normal'
    const sensitive = Boolean(req.sensitive || tone === 'message')
    const collapseKey =
      typeof req.collapseKey === 'string' && req.collapseKey.trim()
        ? `${pluginId || '__host__'}::${req.collapseKey.trim().slice(0, 80)}`
        : undefined
    const actions = sanitizeBubbleActions(req.actions, pluginId)
    const durationMs = clampDuration(req.durationMs, Boolean(actions?.length))
    const allowFallback = req.fallbackToSystemNotification !== false

    // 1. Respect global plugin notification switch & per-plugin mute list
    if (pluginId) {
      if (!ctx.pluginNotificationsEnabled) {
        return {
          result: { ok: true, delivery: 'suppressed', reason: 'plugin-notifications-disabled' }
        }
      }
      if (ctx.mutedPlugins.includes(pluginId)) {
        return {
          result: { ok: true, delivery: 'suppressed', reason: 'plugin-muted' }
        }
      }
    }

    // 2. If pet window is unavailable or chat panel covers bubble space -> optional OS fallback
    if (!ctx.petWindowReady || ctx.chatOpen) {
      if (allowFallback) {
        const masked = applyPrivacyMask({
          title,
          text,
          sourcePluginName: pluginName,
          tone,
          sensitive,
          privacyMode: ctx.privacyMode,
          collapsedCount: 1
        })
        return {
          result: {
            ok: true,
            delivery: 'fallback-notification',
            reason: !ctx.petWindowReady ? 'pet-disabled' : 'chat-open'
          },
          fallbackNotification: {
            title: masked.title || (pluginName ? `${pluginName} 提醒` : 'ToolBox 提醒'),
            body: masked.text,
            pluginId,
            action: actions?.[0]
          }
        }
      }
      return {
        result: {
          ok: true,
          delivery: 'suppressed',
          reason: !ctx.petWindowReady ? 'pet-disabled' : 'chat-open'
        }
      }
    }

    // 3. Merge into currently active bubble if collapseKey matches
    if (collapseKey && this.active && this.active.collapseKey === collapseKey) {
      this.active.collapsedCount += 1
      this.active.text = text
      if (title) this.active.title = title
      if (actions) this.active.actions = actions
      this.active.tone = tone
      this.active.sensitive = this.active.sensitive || sensitive
      this.active.durationMs = durationMs
      this.active.shownAt = ctx.now
      if (pluginId) this.lastPluginNotifyAt.set(pluginId, ctx.now)
      return {
        result: { ok: true, delivery: 'merged', bubbleId: this.active.id },
        display: {
          bubble: this.toBubbleState(this.active, ctx.privacyMode),
          durationMs: this.active.durationMs,
          reaction: resolveToneReaction(tone, req.expression, req.anim)
        }
      }
    }

    // 4. Merge into an already queued bubble if collapseKey matches
    if (collapseKey) {
      const queuedHit = this.queue.find((q) => q.collapseKey === collapseKey)
      if (queuedHit) {
        queuedHit.collapsedCount += 1
        queuedHit.text = text
        if (title) queuedHit.title = title
        if (actions) queuedHit.actions = actions
        queuedHit.tone = tone
        queuedHit.sensitive = queuedHit.sensitive || sensitive
        queuedHit.durationMs = durationMs
        if (pluginId) this.lastPluginNotifyAt.set(pluginId, ctx.now)
        return {
          result: { ok: true, delivery: 'merged', bubbleId: queuedHit.id },
          updatedActiveBubble: this.active
            ? this.toBubbleState(this.active, ctx.privacyMode)
            : undefined
        }
      }
    }

    // 5. Per-plugin anti-spam throttle for normal-priority uncollapsed messages
    if (pluginId && priority !== 'high') {
      const lastAt = this.lastPluginNotifyAt.get(pluginId) ?? 0
      if (lastAt > 0 && ctx.now - lastAt < PET_NOTIFY_RATE_LIMIT_MS) {
        return {
          result: { ok: true, delivery: 'suppressed', reason: 'rate-limited' }
        }
      }
    }

    if (pluginId) {
      this.lastPluginNotifyAt.set(pluginId, ctx.now)
    }

    const item: QueuedPetNotification = {
      id: ++this.seq,
      pluginId,
      pluginName,
      title,
      text,
      tone,
      durationMs,
      expression: req.expression,
      anim: req.anim,
      collapseKey,
      collapsedCount: 1,
      priority,
      sensitive,
      actions,
      createdAt: ctx.now
    }

    // 6. Show immediately if idle OR high priority preempting a normal bubble after minimal dwell
    const shouldQueue =
      this.active !== null &&
      (priority !== 'high' ||
        (this.active.priority === 'high' &&
          ctx.now - (this.active.shownAt ?? this.active.createdAt) < PET_NOTIFY_MIN_DWELL_MS))

    if (shouldQueue) {
      if (this.queue.length >= PET_NOTIFY_MAX_QUEUE) {
        const dropIdx = this.queue.findIndex((q) => q.priority !== 'high')
        if (dropIdx !== -1) {
          this.queue.splice(dropIdx, 1)
        } else {
          this.queue.shift()
        }
      }
      if (priority === 'high') {
        this.queue.unshift(item)
      } else {
        this.queue.push(item)
      }
      return {
        result: { ok: true, delivery: 'queued', bubbleId: item.id },
        updatedActiveBubble: this.active
          ? this.toBubbleState(this.active, ctx.privacyMode)
          : undefined
      }
    }

    this.active = item
    item.shownAt = ctx.now
    return {
      result: { ok: true, delivery: 'pet-bubble', bubbleId: item.id },
      display: {
        bubble: this.toBubbleState(item, ctx.privacyMode),
        durationMs: item.durationMs,
        reaction: resolveToneReaction(tone, req.expression, req.anim)
      }
    }
  }
}
