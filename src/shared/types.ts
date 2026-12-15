export type PluginRuntime = 'web' | 'node' | 'python'

export type PluginCategory =
  | 'developer'
  | 'media'
  | 'text'
  | 'system'
  | 'python'
  | 'utility'

export type PluginSource = 'builtin' | 'external'

export type PluginFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'boolean'
  | 'file'
  | 'directory'

export interface PluginFieldOption {
  label: string
  value: string
}

export interface PluginFormField {
  key: string
  label: string
  type: PluginFieldType
  description?: string
  placeholder?: string
  required?: boolean
  defaultValue?: string | number | boolean
  options?: PluginFieldOption[]
  rows?: number
  accept?: string[]
}

export interface PluginUiSchema {
  submitLabel?: string
  outputMode?: 'auto' | 'json' | 'text' | 'cards'
  fields: PluginFormField[]
}

export type PluginActionMode = 'ui' | 'background'

export interface PluginActionManifest {
  id: string
  name: string
  description?: string
  mode: PluginActionMode
  defaultInput?: Record<string, unknown>
  copyResultField?: string
  focusWindow?: boolean
}

export interface PluginMcpToolManifest {
  /** Plugin-local tool identifier (1-48 chars: letters, digits, _ or -) */
  name: string
  /** Optional display title in Settings & MCP tool annotations */
  title?: string
  /** Natural language description telling AI when & how to call this tool */
  description: string
  /** JSON Schema (type: "object") for arguments; optional if fromUiSchema is true */
  inputSchema?: Record<string, unknown>
  /** Derive inputSchema automatically from manifest.uiSchema.fields */
  fromUiSchema?: boolean
  /** Fixed fields merged with highest priority over AI arguments (e.g. { action: "list" }) */
  fixedInput?: Record<string, unknown>
  /** Optional dedicated script path relative to plugin dir (defaults to pythonScript / nodeScript) */
  script?: string
  /** Hint: tool does not modify files or external state (enabled by default once MCP is on) */
  readOnly?: boolean
  /** Hint: tool may delete/overwrite data */
  destructive?: boolean
  /** Require interactive user confirmation dialog displaying resolved parameters before executing */
  requireConfirmation?: boolean
  /** Optional execution timeout in ms (default 60000, max 600000) */
  timeoutMs?: number
}

export interface PluginManifest {
  id: string
  name: string
  description: string
  version: string
  category: PluginCategory
  runtime: PluginRuntime
  icon: string
  keywords: string[]
  author?: string
  source?: PluginSource
  dirPath?: string
  entry?: string
  pythonScript?: string
  nodeScript?: string
  /** Optional npm dependencies auto-installed on demand for Node plugins */
  nodeDependencies?: Record<string, string>
  uiSchema?: PluginUiSchema
  actions?: PluginActionManifest[]
  mcpTools?: PluginMcpToolManifest[]
  /** Optional Send-To data types accepted by this plugin */
  accepts?: PluginAcceptsSpec[]
  /** Optional quick actions surfaced inside Global Command Palette */
  quickActions?: PluginQuickActionSpec[]
  /** Optional Node.js persistent background script (relative path, e.g. "background.mjs") hosted by main process */
  backgroundScript?: string
  /** Auto-start backgroundScript when ToolBox boots or plugin installs (default true when backgroundScript is set) */
  backgroundAutoStart?: boolean
  /** Declare true if backend python/node scripts need host TOOLBOX_AI_* env injection */
  usesAi?: boolean
}

export type AiProviderKind = 'openai-compatible' | 'anthropic' | 'gemini'

export type AiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export interface AiProfile {
  id: string
  name: string
  provider: AiProviderKind
  baseUrl: string
  apiKey: string
  model: string
  models?: string[]
  temperature?: number
  maxTokens?: number
  /** Optional reasoning/thinking effort; omitted from API requests when undefined */
  reasoningEffort?: AiReasoningEffort
  headers?: Record<string, string>
  tags?: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

/** Redacted AI profile safe to expose to plugins (never leaks raw apiKey) */
export interface AiProfilePublic {
  id: string
  name: string
  provider: AiProviderKind
  baseUrl: string
  model: string
  models: string[]
  hasApiKey: boolean
  apiKeyMasked: string
  temperature?: number
  maxTokens?: number
  reasoningEffort?: AiReasoningEffort
  tags: string[]
  enabled: boolean
  isDefault: boolean
}

export interface AiConfigSnapshot {
  defaultProfileId: string | null
  profiles: AiProfile[]
}

export interface AiPublicSnapshot {
  defaultProfileId: string | null
  profiles: AiProfilePublic[]
}

export interface AiProfileUpsertInput {
  id?: string
  name: string
  provider: AiProviderKind
  baseUrl: string
  apiKey: string
  model: string
  models?: string[]
  temperature?: number
  maxTokens?: number
  reasoningEffort?: AiReasoningEffort
  headers?: Record<string, string>
  tags?: string[]
  enabled?: boolean
  setAsDefault?: boolean
}

export type AiChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface AiToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface AiToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  rawArguments?: string
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | AiChatContentPart[]
  /** Present on assistant messages that invoked tools */
  toolCalls?: AiToolCall[]
  /** Required on role='tool' messages */
  toolCallId?: string
  /** Optional tool name for role='tool' messages (required by Gemini) */
  name?: string
}

export interface AiChatRequest {
  /** Target profile ID; omit to use the global default AI profile */
  profileId?: string
  /** Optional model override (defaults to profile.model) */
  model?: string
  messages: AiChatMessage[]
  temperature?: number
  maxTokens?: number
  /** Optional per-call override of profile reasoningEffort */
  reasoningEffort?: AiReasoningEffort
  responseFormat?: 'text' | 'json'
  /** Optional function-calling tool definitions supported across OpenAI / Anthropic / Gemini */
  tools?: AiToolDefinition[]
  toolChoice?: 'auto' | 'none' | 'required' | { name: string }
  timeoutMs?: number
  /** Enable incremental token streaming via ai:stream IPC events */
  stream?: boolean
  /** Caller-generated correlation ID used for streaming events and cancellation */
  streamId?: string
}

export interface AiChatStreamEvent {
  streamId: string
  kind: 'delta' | 'reasoning' | 'tool_call_start' | 'done' | 'error'
  delta?: string
  toolName?: string
  error?: string
}

export interface AiChatResponse {
  ok: boolean
  content?: string
  toolCalls?: AiToolCall[]
  model?: string
  profileId?: string
  profileName?: string
  provider?: AiProviderKind
  usage?: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
  }
  durationMs: number
  cancelled?: boolean
  error?: string
}

export interface AiModelsFetchResult {
  ok: boolean
  models: string[]
  error?: string
}

export type PetAnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'jump'
  | 'wave'
  | 'sit'
  | 'dance'
  | 'victory'
  | 'hurt'
  | 'sleep'
  | 'thinking'
  | 'talking'
  | 'hold_file'

export type PetDanceId = 'shakeit' | 'mmd1' | 'robot' | 'walk' | 'procedural'

export type PetExpressionId =
  | 'normal'
  | 'smile'
  | 'happy'
  | 'starry'
  | 'shy'
  | 'surprised'
  | 'sleepy'
  | 'thinking'
  | 'smug'
  | 'sad'
  | 'cry'
  | 'dizzy'
  | 'deadpan'

export type PetShaderMode =
  | 'toon'
  | 'anime-soft'
  | 'sunset-glow'
  | 'porcelain'
  | 'cyber-holo'
  | 'standard'

export interface PetPersonaOverride {
  /** Custom display/AI name overriding the model name */
  customName?: string
  /** Custom system prompt overriding the auto-generated prompt for this pet */
  customSystemPrompt?: string
}

export interface PetCustomModelEntry {
  id: string
  name: string
  fileName: string
  filePath: string
  sizeBytes: number
  sha256: string
  addedAt: string
}

export interface PetModelImportResult {
  ok: boolean
  canceled?: boolean
  deduplicated?: boolean
  entry?: PetCustomModelEntry
  snapshot?: PetSnapshot
  error?: string
}

export interface PetConfig {
  enabled: boolean
  /** Bumped when introducing desktop pet so users receive a one-time opt-in prompt */
  onboardingPromptedVersion: string | null
  /** null = follow ToolBox global default AI profile */
  aiProfileId: string | null
  aiSystemPrompt: string
  /** Per-pet custom AI name & system prompt overrides keyed by '__builtin__' or customModel.id */
  petPersonas?: Record<string, PetPersonaOverride>
  aiTemperature: number
  aiMaxHistory: number
  /** Allow desktop pet AI chat to call enabled internal ToolBox MCP plugin tools */
  mcpEnabled: boolean
  scale: number
  shaderMode: PetShaderMode
  defaultDance: PetDanceId
  headFollowsCursor: boolean
  lockedPosition: boolean
  alwaysOnTop: boolean
  reminderEnabled: boolean
  reminderIntervalMinutes: number
  reminderMessage: string
  /** Allow plugins to display interactive notifications via desktop pet bubbles */
  pluginNotificationsEnabled?: boolean
  /** Mask sensitive/message body text on desktop bubbles to protect privacy */
  pluginNotificationPrivacyMode?: boolean
  /** Plugin IDs muted from triggering pet bubbles */
  mutedNotificationPlugins?: string[]
  /** Automatically announce completed/failed Background Jobs via desktop pet */
  notifyBackgroundJobs?: boolean
  /** null = built-in Manbo (model2.fbx); string = cached custom GLB model id */
  activeModelId: string | null
  /** Horizontal orientation offset in degrees (-180..180) for custom GLB models */
  customModelYawDeg: number
  windowX?: number
  windowY?: number
  /** Internal schema version for migrating legacy 440x500 window bounds to tight dynamic sizing */
  windowBoundsVersion?: number
}

export interface PetSnapshot {
  config: PetConfig
  windowOpen: boolean
  needsOnboarding: boolean
  customModels: PetCustomModelEntry[]
}

export interface PetCommandEvent {
  type:
    | 'set-anim'
    | 'set-dance'
    | 'set-expression'
    | 'toggle-chat'
    | 'say'
    | 'trigger-reminder'
    | 'reset-position'
    | 'drop-files'
  anim?: PetAnimState
  loop?: boolean
  duration?: number
  dance?: PetDanceId
  expression?: PetExpressionId | null
  silent?: boolean
  text?: string
  durationMs?: number
  filePaths?: string[]
}

export interface PetUiState {
  chatOpen: boolean
  menuOpen: boolean
  animState: PetAnimState
  activeExpr: PetExpressionId
  heldFiles: PetDroppedFileInfo[]
}

export type PetNotificationTone = 'info' | 'success' | 'warning' | 'error' | 'message'

export type PetBubbleActionKind =
  | 'plugin-action'
  | 'open-plugin'
  | 'open-path'
  | 'show-in-folder'
  | 'open-url'
  | 'dismiss'

export interface PetBubbleAction {
  id: string
  label: string
  kind?: PetBubbleActionKind
  pluginId?: string
  actionId?: string
  payload?: Record<string, unknown>
  targetPath?: string
  url?: string
  primary?: boolean
  /** When false on plugin-action, runs silently in background service without focusing main window */
  focusWindow?: boolean
}

export interface PetNotifyRequest {
  pluginId?: string
  pluginName?: string
  title?: string
  text: string
  tone?: PetNotificationTone
  durationMs?: number
  expression?: PetExpressionId
  anim?: PetAnimState
  /** Collapse consecutive updates from the same plugin + conversation/task into one bubble */
  collapseKey?: string
  priority?: 'normal' | 'high'
  /** Marks body content as private (masked when user enables Privacy Mode) */
  sensitive?: boolean
  /** Fall back to OS notification if pet window is disabled/closed (default true) */
  fallbackToSystemNotification?: boolean
  /** Up to 2 interactive buttons rendered inside the floating pet bubble */
  actions?: PetBubbleAction[]
}

export interface PetNotifyResult {
  ok: boolean
  delivery: 'pet-bubble' | 'queued' | 'merged' | 'fallback-notification' | 'suppressed'
  bubbleId?: number
  reason?: string
}

export interface PetReactRequest {
  pluginId?: string
  expression?: PetExpressionId | null
  anim?: PetAnimState
  durationMs?: number
}

export interface PetPluginStatus {
  enabled: boolean
  windowOpen: boolean
  petName: string
  pluginNotificationsEnabled: boolean
  privacyMode: boolean
  muted: boolean
}

export interface PetBubbleState {
  id: number
  text: string
  title?: string
  sourcePluginId?: string
  sourcePluginName?: string
  tone?: PetNotificationTone
  collapsedCount?: number
  queuePending?: number
  actions?: PetBubbleAction[]
}

export interface PetHeldFilesEvent {
  files: PetDroppedFileInfo[]
  announce: boolean
}

export interface PetCursorEvent {
  relX: number
  relY: number
  winW: number
  winH: number
  inside: boolean
}

export interface PetDroppedFileInfo {
  path: string
  name: string
  ext: string
  sizeBytes: number
  isDirectory: boolean
  /** Optional short UTF-8 preview for small text/code/json files */
  previewText?: string
}

export interface McpConfirmSummary {
  title?: string
  message?: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
}

export interface PetMcpPreflightResult {
  ok: boolean
  needsConfirmation: boolean
  summary?: McpConfirmSummary
  error?: string
  toolTitle?: string
  pluginName?: string
}

export interface PetMcpToolCallResult {
  ok: boolean
  text: string
  error?: string
  toolTitle?: string
  pluginName?: string
  durationMs: number
}

export interface PetDirEntryInfo {
  name: string
  path: string
  isDirectory: boolean
  sizeBytes: number
  mtimeMs: number
}

export interface PetDirListResult {
  ok: boolean
  dirPath: string
  entries: PetDirEntryInfo[]
  truncated?: boolean
  error?: string
}

export interface PetFileReadResult {
  ok: boolean
  filePath: string
  content?: string
  sizeBytes?: number
  offset?: number
  hasMore?: boolean
  error?: string
}

export interface PetChatHistoryStep {
  id: string
  stepIndex: number
  kind: 'builtin' | 'mcp' | 'reaction' | 'wait' | 'nudge'
  toolName: string
  label: string
  status: 'running' | 'ok' | 'error' | 'aborted'
  argsSummary?: string
  resultSummary?: string
  durationMs?: number
}

export interface PetChatHistoryArtifact {
  kind: 'url' | 'file'
  value: string
  label: string
  mediaKind?: 'video' | 'image' | 'audio' | 'doc' | 'file'
}

export interface PetChatHistoryItem {
  id: string
  role: 'user' | 'assistant'
  content: string
  reactionBadge?: string
  attachedLabel?: string
  memorySummary?: string
  totalDurationMs?: number
  timestamp?: number
  artifacts?: PetChatHistoryArtifact[]
  steps?: PetChatHistoryStep[]
}

export type TransferDataKind =
  | 'text'
  | 'url'
  | 'json'
  | 'image'
  | 'audio'
  | 'video'
  | 'file'
  | 'files'

export interface TransferPayload {
  kind: TransferDataKind
  text?: string
  filePaths?: string[]
  imageDataUrl?: string
  mime?: string
  title?: string
  sourcePluginId?: string
  meta?: Record<string, unknown>
}

export interface PluginAcceptsSpec {
  id: string
  label: string
  description?: string
  kinds: TransferDataKind[]
  extensions?: string[]
  actionId?: string
}

export interface PluginQuickActionSpec {
  id: string
  title: string
  description?: string
  keywords?: string[]
  actionId?: string
}

export interface TransferTargetDescriptor {
  id: string
  pluginId?: string
  actionId?: string
  label: string
  description?: string
  kind: 'pet' | 'builtin-plugin' | 'external-plugin' | 'system'
  kinds: TransferDataKind[]
  extensions?: string[]
  priority?: number
}

export interface TransferDispatchResult {
  ok: boolean
  targetId?: string
  label?: string
  error?: string
}

export interface TransferReceivedEvent {
  targetId: string
  pluginId: string
  actionId?: string
  payload: TransferPayload
  receivedAt: number
}

export type BackgroundJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled'

export interface BackgroundJobArtifact {
  kind: 'file' | 'url' | 'text'
  label: string
  value: string
}

export interface BackgroundJobRecord {
  id: string
  title: string
  pluginId?: string
  kind: 'media' | 'python' | 'automation' | 'transfer' | 'general'
  status: BackgroundJobStatus
  progress: number
  stage?: string
  summary?: string
  error?: string
  cancelable: boolean
  artifacts?: BackgroundJobArtifact[]
  createdAt: number
  updatedAt: number
  startedAt?: number
  endedAt?: number
}

export interface BackgroundJobCreateInput {
  id?: string
  title: string
  pluginId?: string
  kind?: BackgroundJobRecord['kind']
  status?: 'queued' | 'running'
  progress?: number
  stage?: string
  cancelable?: boolean
}

export interface BackgroundJobUpdatePatch {
  status?: 'queued' | 'running'
  progress?: number
  stage?: string
  summary?: string
  artifacts?: BackgroundJobArtifact[]
}

export interface JobsSnapshot {
  activeCount: number
  totalCount: number
  jobs: BackgroundJobRecord[]
}

export interface PetPromptEvent {
  text: string
  autoSend: boolean
  id: number
}

export type AutomationTriggerKind = 'cron' | 'folder_watch' | 'clipboard' | 'manual'

export type AutomationStepKind =
  | 'condition'
  | 'mcp_tool'
  | 'ai_prompt'
  | 'send_to'
  | 'clipboard_write'
  | 'notify'
  | 'pet_say'
  | 'pet_ask'

export interface AutomationTrigger {
  kind: AutomationTriggerKind
  cron?: string
  watchDir?: string
  extensions?: string[]
  clipboardRegex?: string
  cooldownSeconds?: number
}

export interface AutomationStep {
  id: string
  kind: AutomationStepKind
  label?: string
  conditionInput?: string
  conditionRegex?: string
  mcpToolName?: string
  mcpArgsJson?: string
  aiProfileId?: string
  aiSystemPrompt?: string
  aiPrompt?: string
  targetId?: string
  textTemplate?: string
  filePathTemplate?: string
  notifyTitle?: string
}

export interface AutomationRule {
  id: string
  name: string
  description?: string
  enabled: boolean
  trigger: AutomationTrigger
  steps: AutomationStep[]
  createdAt: number
  updatedAt: number
}

export interface AutomationStepLog {
  stepId: string
  kind: AutomationStepKind
  label: string
  status: 'ok' | 'skipped' | 'error'
  output?: string
  error?: string
  durationMs: number
}

export interface AutomationRunLog {
  id: string
  ruleId: string
  ruleName: string
  triggerKind: AutomationTriggerKind
  ok: boolean
  stoppedEarly?: boolean
  startedAt: number
  durationMs: number
  steps: AutomationStepLog[]
}

export interface AutomationSnapshot {
  rules: AutomationRule[]
  recentLogs: AutomationRunLog[]
}

export interface ScreenshotDisplayCapture {
  sessionId: number
  displayId: string
  bounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
  dataUrl: string
}

export interface ScreenshotActionPayload {
  action: 'copy' | 'save' | 'pin' | 'send-to' | 'copy-color'
  dataUrl?: string
  colorHex?: string
  targetId?: string
  regionScreenBounds?: { x: number; y: number; width: number; height: number }
}

export interface ScreenshotResult {
  ok: boolean
  canceled?: boolean
  filePath?: string
  pinId?: string
  message?: string
  error?: string
}

export interface PinWindowData {
  id: string
  dataUrl: string
  naturalWidth: number
  naturalHeight: number
}

export interface SelectionContextState {
  id: number
  text: string
  fromSelection: boolean
}

export interface LauncherResultItem {
  id: string
  category: 'instant' | 'plugin' | 'action' | 'clipboard' | 'storage' | 'manbo' | 'system'
  title: string
  subtitle?: string
  badge?: string
  actionKind:
    | 'copy'
    | 'clipboard'
    | 'storage-item'
    | 'open-plugin'
    | 'plugin-action'
    | 'ask-manbo'
    | 'system'
  copyText?: string
  clipboardId?: string
  storageScope?: string
  storageKey?: string
  pluginId?: string
  actionId?: string
  prompt?: string
  systemCommand?: string
}

export interface LauncherExecuteResult {
  ok: boolean
  message?: string
  error?: string
}

export interface SecretKeyMeta {
  scope: string
  key: string
  encrypted: boolean
  updatedAt: number
}

export interface SecretScopeSummary {
  scope: string
  count: number
  encryptedCount: number
  updatedAt: number
}

export interface SecretVaultSnapshot {
  encryptionAvailable: boolean
  platform: string
  totalKeys: number
  scopes: SecretScopeSummary[]
}

export interface PluginStorageSetMeta {
  title?: string
  tags?: string[]
  searchableText?: string
}

export interface PluginStorageEntry {
  scope: string
  key: string
  value: unknown
  title?: string
  tags?: string[]
  updatedAt: number
  sizeBytes: number
}

export interface PluginStorageSearchHit {
  scope: string
  key: string
  title: string
  tags?: string[]
  snippet: string
  score: number
  updatedAt: number
}

export interface PluginStorageScopeSummary {
  scope: string
  itemCount: number
  totalBytes: number
  updatedAt: number
}

export interface PluginStorageStats {
  totalScopes: number
  totalItems: number
  totalBytes: number
  scopes: PluginStorageScopeSummary[]
}

export interface BackupInstalledPluginRef {
  id: string
  name: string
  version: string
}

export interface BackupCounts {
  aiProfiles: number
  secrets: number
  storageItems: number
  hotkeys: number
  installedPlugins: number
  hasPetConfig: boolean
  hasMcpConfig: boolean
  hasClipboardConfig: boolean
}

export interface BackupExportOptions {
  includeSecrets: boolean
  passphrase?: string
}

export interface BackupExportResult {
  ok: boolean
  canceled?: boolean
  filePath?: string
  sizeBytes?: number
  encrypted?: boolean
  sanitized?: boolean
  counts?: BackupCounts
  error?: string
}

export interface BackupInspectResult {
  ok: boolean
  filePath?: string
  createdAt?: string
  appVersion?: string
  platform?: string
  encrypted?: boolean
  sanitized?: boolean
  needsPassphrase?: boolean
  counts?: BackupCounts
  missingPlugins?: BackupInstalledPluginRef[]
  error?: string
}

export interface BackupImportSections {
  ai?: boolean
  secrets?: boolean
  pluginStorage?: boolean
  hotkeys?: boolean
  petConfig?: boolean
  mcpConfig?: boolean
  clipboardConfig?: boolean
}

export interface BackupImportOptions {
  filePath: string
  passphrase?: string
  mergeMode?: 'merge' | 'overwrite'
  sections?: BackupImportSections
}

export interface BackupImportResult {
  ok: boolean
  restored?: {
    aiProfiles: number
    secrets: number
    storageItems: number
    hotkeys: number
  }
  missingPlugins?: BackupInstalledPluginRef[]
  error?: string
}

export type ClipboardItemKind = 'text' | 'code' | 'url' | 'color' | 'image' | 'files'

export interface ClipboardFileRef {
  path: string
  name: string
  sizeBytes: number
  isDirectory: boolean
  exists?: boolean
  hasSnapshot?: boolean
  snapshotBytes?: number
}

export interface ClipboardHistoryEntry {
  id: string
  kind: ClipboardItemKind
  fingerprint: string
  pinned: boolean
  createdAt: number
  updatedAt: number
  copyCount: number
  memoryBytes: number
  preview: string
  text?: string
  textTruncated?: boolean
  charCount?: number
  lineCount?: number
  imageWidth?: number
  imageHeight?: number
  imageBytes?: number
  thumbnailDataUrl?: string
  imageFilePath?: string
  files?: ClipboardFileRef[]
}

export interface ClipboardConfig {
  enabled: boolean
  paused: boolean
  maxItems: number
  maxMemoryMB: number
  snapshotSmallFiles: boolean
  maxSnapshotFileMB: number
}

export interface ClipboardSnapshot {
  config: ClipboardConfig
  items: ClipboardHistoryEntry[]
  totalMemoryBytes: number
  maxMemoryBytes: number
  pinnedCount: number
  countsByKind: Record<ClipboardItemKind, number>
}

export interface McpServerConfig {
  enabled: boolean
  port: number
  requireAuth: boolean
  authToken: string
  /** Exposed tool name -> explicit enabled/disabled override */
  toolOverrides: Record<string, boolean>
}

export interface McpExposedToolInfo {
  exposedName: string
  toolName: string
  pluginId: string
  pluginName: string
  pluginIcon: string
  pluginRuntime: PluginRuntime
  title: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
  destructive: boolean
  requireConfirmation?: boolean
  timeoutMs: number
  enabled: boolean
  defaultEnabled: boolean
}

export interface McpCallLogEntry {
  id: string
  timestamp: number
  exposedName: string
  pluginId: string
  pluginName: string
  ok: boolean
  durationMs: number
  argsSummary: string
  resultSummary?: string
  error?: string
  clientName?: string
}

export interface McpServerSnapshot {
  config: McpServerConfig
  running: boolean
  endpointUrl: string
  error?: string | null
  activeCalls: number
  lastActiveTool?: string | null
  connectedClients: number
  tools: McpExposedToolInfo[]
  enabledToolsCount: number
  totalToolsCount: number
  recentLogs: McpCallLogEntry[]
}

export type HotkeyScope = 'global' | 'app'

export type HotkeyTargetKind = 'system' | 'open-plugin' | 'plugin-action'

export type SystemHotkeyActionId =
  | 'toggle-window'
  | 'command-palette'
  | 'open-settings'
  | 'global-launcher'
  | 'region-screenshot'
  | 'selection-ask'

export interface HotkeyBinding {
  id: string
  accelerator: string
  scope: HotkeyScope
  enabled: boolean
  targetKind: HotkeyTargetKind
  systemAction?: SystemHotkeyActionId
  pluginId?: string
  actionId?: string
  actionMode?: PluginActionMode
  actionDefaultInput?: Record<string, unknown>
  actionCopyResultField?: string
  actionFocusWindow?: boolean
  label?: string
}

export interface HotkeyRegistrationStatus {
  id: string
  accelerator: string
  registered: boolean
  error?: string
}

export interface HotkeysSnapshot {
  bindings: HotkeyBinding[]
  statuses: Record<string, HotkeyRegistrationStatus>
}

export interface HotkeyTriggerEvent {
  bindingId: string
  targetKind: HotkeyTargetKind
  systemAction?: SystemHotkeyActionId
  pluginId?: string
  actionId?: string
  payload?: Record<string, unknown>
  focusWindow: boolean
  source: 'hotkey' | 'manual'
  timestamp: number
}

export interface PluginBackgroundServiceInfo {
  pluginId: string
  pluginName: string
  script: string
  autoStart: boolean
  running: boolean
  pid?: number
  startedAt?: number
  restartCount: number
  lastError?: string
  lastEventAt?: number
}

export interface PluginBackgroundSnapshot {
  services: PluginBackgroundServiceInfo[]
}

export interface PluginBackgroundEvent {
  pluginId: string
  event: string
  data?: unknown
  timestamp: number
}

export interface PluginBackgroundRpcResult {
  ok: boolean
  result?: unknown
  error?: string
}

export interface PluginActionRunRequest {
  pluginId: string
  actionId: string
  mode: PluginActionMode
  defaultInput?: Record<string, unknown>
  copyResultField?: string
  focusWindow?: boolean
  label?: string
}

export interface PluginActionRunResult {
  ok: boolean
  message?: string
  copiedText?: boolean
  error?: string
}

export interface ExternalPluginLoadError {
  folder: string
  message: string
}

export interface ExternalPluginsSnapshot {
  pluginsDir: string
  plugins: PluginManifest[]
  errors: ExternalPluginLoadError[]
}

export interface PluginPackagePreview {
  ok: boolean
  sourceKind?: 'zip' | 'json' | 'directory'
  sourcePath?: string
  manifest?: PluginManifest
  files?: string[]
  alreadyInstalled?: boolean
  error?: string
}

export interface PluginInstallResult {
  ok: boolean
  pluginId?: string
  pluginName?: string
  installedDir?: string
  error?: string
}

export interface PluginExportResult {
  ok: boolean
  canceled?: boolean
  filePath?: string
  sizeBytes?: number
  error?: string
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'

export interface UpdateStatusSnapshot {
  currentVersion: string
  serverUrl: string
  defaultServerUrl: string
  autoDownload: boolean
  checkIntervalSeconds: number
  state: UpdateState
  latestVersion?: string
  releaseNotes?: string
  publishedAt?: string
  artifactKind?: 'setup' | 'portable' | 'patch' | 'dmg' | 'zip'
  artifactName?: string
  totalBytes?: number
  downloadedBytes?: number
  downloadPercent?: number
  downloadedPath?: string
  requiresRestart?: boolean
  lastCheckedAt?: number
  error?: string
}

export interface HubUser {
  id: string
  username: string
  displayName: string
  bio: string
  createdAt: string
}

export interface HubAuthState {
  loggedIn: boolean
  serverUrl: string
  user: HubUser | null
}

export interface MarketPluginItem {
  id: string
  name: string
  description: string
  version: string
  category: PluginCategory
  runtime: PluginRuntime
  icon: string
  keywords: string[]
  authorId: string
  authorUsername: string
  authorName: string
  downloads: number
  sizeBytes: number
  sha256: string
  files: string[]
  changelog: string
  createdAt: string
  updatedAt: string
}

export interface MarketListResult {
  ok: boolean
  serverUrl: string
  plugins: MarketPluginItem[]
  error?: string
}

export interface MarketPetItem {
  id: string
  name: string
  description: string
  tags: string[]
  authorId: string
  authorUsername: string
  authorName: string
  downloads: number
  sizeBytes: number
  sha256: string
  yawOffsetDeg: number
  thumbnailUrl?: string
  createdAt: string
  updatedAt: string
}

export interface MarketPetListResult {
  ok: boolean
  serverUrl: string
  pets: MarketPetItem[]
  error?: string
}

export interface MarketPetPublishInput {
  modelId?: string
  filePath?: string
  name: string
  description?: string
  tags?: string[]
  yawOffsetDeg?: number
  thumbnailDataUrl?: string
  petId?: string
}

export interface MarketPetPublishResult {
  ok: boolean
  pet?: MarketPetItem
  error?: string
}

export interface MarketPetInstallResult {
  ok: boolean
  deduplicated?: boolean
  entry?: PetCustomModelEntry
  snapshot?: PetSnapshot
  error?: string
}

export interface HubAuthResult {
  ok: boolean
  user?: HubUser
  error?: string
}

export interface HubPublishResult {
  ok: boolean
  plugin?: MarketPluginItem
  error?: string
}

export interface PythonEnvInfo {
  uvAvailable: boolean
  uvBundled?: boolean
  uvVersion: string | null
  uvPath: string | null
  pythonAvailable: boolean
  pythonVersion: string | null
  pythonPath: string | null
}

export interface NodeEnvInfo {
  nodeVersion: string
  managerAvailable: boolean
  managerName: 'pnpm' | 'bun' | 'npm' | null
  managerBundled: boolean
  managerVersion: string | null
  managerPath: string | null
  registry: string
  cacheDir: string
  cachedEnvCount: number
  cacheSizeBytes: number
}

export interface PythonRunRequest {
  runId: string
  scriptPath?: string
  code?: string
  input?: unknown
  args?: string[]
  cwd?: string
  engine?: 'auto' | 'uv' | 'python'
  timeoutMs?: number
  extraEnv?: Record<string, string>
}

export interface PythonStreamEvent {
  runId: string
  stream: 'stdout' | 'stderr' | 'system'
  data: string
  timestamp: number
}

export interface PythonRunResult {
  runId: string
  ok: boolean
  exitCode: number | null
  cancelled?: boolean
  durationMs: number
  engineUsed: 'uv' | 'python'
  stdout: string
  stderr: string
  result?: unknown
  error?: string
}

export interface ExternalPluginRunRequest {
  pluginId: string
  runId: string
  input: Record<string, unknown>
  engine?: 'auto' | 'uv' | 'python'
  scriptOverride?: string
  /** Optional global AI profile ID to inject into backend TOOLBOX_AI_* env (when plugin.usesAi is true) */
  aiProfileId?: string
}

export interface ExternalPluginRunResult {
  runId: string
  ok: boolean
  durationMs: number
  stdout: string
  stderr: string
  result?: unknown
  error?: string
  engineUsed?: 'uv' | 'python' | 'node'
  cancelled?: boolean
}

export interface SystemInfo {
  platform: string
  release: string
  arch: string
  hostname: string
  cpus: number
  cpuModel: string
  totalMemMB: number
  freeMemMB: number
  uptimeSeconds: number
  nodeVersion: string
  electronVersion: string
  chromeVersion: string
  appVersion: string
  pluginsDir: string
  networkInterfaces: {
    name: string
    address: string
    family: string
    internal: boolean
  }[]
}

export interface PortEntry {
  protocol: string
  localAddress: string
  port: number
  state: string
  pid: number
  processName: string
}

export interface FilePickOptions {
  title?: string
  mode?: 'file' | 'directory'
  multi?: boolean
  filters?: { name: string; extensions: string[] }[]
}

export interface SaveBinaryFileRequest {
  dataBase64: string
  defaultName: string
  defaultDir?: string
  silent?: boolean
  filters?: { name: string; extensions: string[] }[]
}

export interface SaveBinaryFileResult {
  ok: boolean
  canceled?: boolean
  filePath?: string
  error?: string
}

export interface AudioTrackInfo {
  index: number
  codec: string
  sampleRate: number
  channels: number
  channelLayout: string
  bitrateKbps: number | null
  language: string | null
  title: string | null
}

export interface VideoProbeInfo {
  available: boolean
  filePath: string
  fileName: string
  fileSizeBytes: number
  durationSeconds: number
  width: number
  height: number
  fps: number
  videoCodec: string
  pixFmt?: string
  hasAlpha?: boolean
  audioCodec: string | null
  bitrateKbps: number | null
  hasAttachedPic: boolean
  audioTracks: AudioTrackInfo[]
  error?: string
}

export interface DesktopSourceInfo {
  id: string
  name: string
  kind: 'screen' | 'window'
  thumbnailDataUrl: string
  appIconDataUrl: string | null
}

export interface MediaProgressEvent {
  runId: string
  percent: number
  message?: string
}

export interface VideoToGifRequest {
  runId: string
  filePath: string
  startTime: number
  duration: number
  fps: number
  width: number
  speed: number
  quality: 'high' | 'balanced' | 'compact'
  loopMode: 'infinite' | 'once' | 'pingpong'
  transparent?: boolean
}

export interface VideoToGifResult {
  ok: boolean
  outputPath?: string
  sizeBytes?: number
  durationMs?: number
  cancelled?: boolean
  error?: string
}

export interface AudioExtractRequest {
  runId: string
  filePath: string
  outputDir?: string
  silent?: boolean
  trackIndex?: number
  format: 'copy' | 'mp3' | 'wav' | 'flac' | 'm4a' | 'ogg'
  bitrateKbps?: number
  sampleRate?: number
  channels?: number
  startTime?: number
  endTime?: number
  normalize?: boolean
  trimSilence?: boolean
  fadeSeconds?: number
}

export interface AudioExtractResult {
  ok: boolean
  canceled?: boolean
  cancelled?: boolean
  outputPath?: string
  sizeBytes?: number
  durationMs?: number
  error?: string
}

export interface TranscodeRecordingRequest {
  runId: string
  data: Uint8Array
  inputExt: string
  outputFormat: 'mp4' | 'webm' | 'gif' | 'wav' | 'mp3' | 'm4a' | 'flac' | 'ogg'
  defaultName: string
  bitrateKbps?: number
  fps?: number
  gifWidth?: number
  normalize?: boolean
  trimSilence?: boolean
}

export interface TranscodeRecordingResult {
  ok: boolean
  canceled?: boolean
  cancelled?: boolean
  filePath?: string
  sizeBytes?: number
  durationMs?: number
  error?: string
}

export interface FfmpegFrameRequest {
  filePath: string
  timeSeconds?: number
  attachedPic?: boolean
  format?: 'png' | 'jpeg' | 'webp'
  quality?: number
  maxWidth?: number
}

export interface FfmpegFrameResult {
  ok: boolean
  dataUrl?: string
  width?: number
  height?: number
  error?: string
}

export interface ManagedBrowserExecutableInfo {
  label: string
  path: string
}

export interface ManagedBrowserProfile {
  id: string
  name: string
  description?: string
  createdAt: number
  lastUsedAt?: number
  userDataDir: string
  running: boolean
  headless?: boolean
  port?: number
  pid?: number
  tabsCount?: number
}

export interface ManagedBrowserTab {
  id: string
  title: string
  url: string
  type: string
  webSocketDebuggerUrl?: string
}

export interface ManagedBrowserSnapshot {
  executablePath: string | null
  customExecutablePath: string
  detectedExecutables: ManagedBrowserExecutableInfo[]
  profiles: ManagedBrowserProfile[]
}

export interface ManagedBrowserEvalResult {
  ok: boolean
  value?: unknown
  tabId?: string
  url?: string
  title?: string
  error?: string
}

export interface ManagedBrowserTextResult {
  ok: boolean
  tabId?: string
  url?: string
  title?: string
  text?: string
  truncated?: boolean
  error?: string
}

export interface ManagedBrowserScreenshotResult {
  ok: boolean
  tabId?: string
  url?: string
  title?: string
  dataUrl?: string
  error?: string
}

export interface ToolboxAPI {
  app: {
    getSystemInfo: () => Promise<SystemInfo>
    openPath: (targetPath: string) => Promise<string>
    showInFolder: (targetPath: string) => Promise<void>
    openExternal: (url: string) => Promise<void>
    pickPath: (options?: FilePickOptions) => Promise<string | null>
    pickPaths: (options?: FilePickOptions) => Promise<string[]>
    startDrag: (filePaths: string[]) => void
    focusWindow: () => Promise<void>
    minimizeWindow: () => Promise<void>
    getFilePath: (file: File) => string
    copyText: (text: string) => Promise<void>
    copyImageDataUrl: (dataUrl: string) => Promise<boolean>
    readClipboardImage: () => Promise<string | null>
    readTextFile: (filePath: string) => Promise<{ ok: boolean; content?: string; error?: string }>
    saveBinaryFile: (request: SaveBinaryFileRequest) => Promise<SaveBinaryFileResult>
    setThemeOverlay: (theme: 'dark' | 'light') => Promise<void>
  }
  hotkeys: {
    getSnapshot: () => Promise<HotkeysSnapshot>
    saveBindings: (bindings: HotkeyBinding[]) => Promise<HotkeysSnapshot>
    setSuspended: (suspended: boolean) => Promise<void>
    triggerBinding: (bindingId: string) => Promise<PluginActionRunResult>
    runPluginAction: (request: PluginActionRunRequest) => Promise<PluginActionRunResult>
    onTrigger: (listener: (event: HotkeyTriggerEvent) => void) => () => void
    onToast: (
      listener: (payload: { message: string; kind?: 'info' | 'success' | 'error' }) => void
    ) => () => void
  }
  system: {
    listPorts: () => Promise<PortEntry[]>
  }
  media: {
    systemAudioSupported: boolean
    checkFfmpeg: () => Promise<{
      available: boolean
      bundled: boolean
      version: string | null
      path: string | null
    }>
    probeVideo: (filePath: string) => Promise<VideoProbeInfo>
    extractFrame: (request: FfmpegFrameRequest) => Promise<FfmpegFrameResult>
    extractFilmstrip: (
      filePath: string,
      count?: number
    ) => Promise<{ ok: boolean; frames: { time: number; dataUrl: string }[]; error?: string }>
    listDesktopSources: () => Promise<DesktopSourceInfo[]>
    selectCaptureSource: (opts: { sourceId: string; includeSystemAudio: boolean }) => Promise<void>
    videoToGif: (request: VideoToGifRequest) => Promise<VideoToGifResult>
    saveFileCopy: (opts: {
      sourcePath: string
      defaultName: string
      defaultDir?: string
      silent?: boolean
      filters?: { name: string; extensions: string[] }[]
    }) => Promise<SaveBinaryFileResult>
    extractAudio: (request: AudioExtractRequest) => Promise<AudioExtractResult>
    transcodeRecording: (request: TranscodeRecordingRequest) => Promise<TranscodeRecordingResult>
    cancelJob: (runId: string) => Promise<boolean>
    onProgress: (listener: (event: MediaProgressEvent) => void) => () => void
  }
  python: {
    getEnv: () => Promise<PythonEnvInfo>
    run: (request: PythonRunRequest) => Promise<PythonRunResult>
    cancel: (runId: string) => Promise<boolean>
    onStream: (listener: (event: PythonStreamEvent) => void) => () => void
  }
  plugins: {
    listExternal: () => Promise<ExternalPluginsSnapshot>
    reloadExternal: () => Promise<ExternalPluginsSnapshot>
    openPluginsDir: () => Promise<string>
    runExternal: (request: ExternalPluginRunRequest) => Promise<ExternalPluginRunResult>
    inspectPackagePath: (sourcePath: string) => Promise<PluginPackagePreview>
    installFromPath: (sourcePath: string) => Promise<PluginInstallResult>
    inspectBundleText: (rawText: string) => Promise<PluginPackagePreview>
    installFromBundleText: (rawText: string) => Promise<PluginInstallResult>
    exportPackage: (pluginId: string) => Promise<PluginExportResult>
    uninstallExternal: (pluginId: string) => Promise<{ ok: boolean; error?: string }>
    getNodeEnv: () => Promise<NodeEnvInfo>
    clearNodeDepsCache: () => Promise<{ ok: boolean; removedEnvs: number; error?: string }>
    openNodeDepsDir: () => Promise<string>
    getBackgroundSnapshot: () => Promise<PluginBackgroundSnapshot>
    startBackground: (pluginId: string) => Promise<PluginBackgroundSnapshot>
    stopBackground: (pluginId: string) => Promise<PluginBackgroundSnapshot>
    restartBackground: (pluginId: string) => Promise<PluginBackgroundSnapshot>
    callBackgroundRpc: (
      pluginId: string,
      method: string,
      params?: Record<string, unknown>,
      timeoutMs?: number
    ) => Promise<PluginBackgroundRpcResult>
    onBackgroundStatus: (listener: (snapshot: PluginBackgroundSnapshot) => void) => () => void
    onBackgroundEvent: (listener: (event: PluginBackgroundEvent) => void) => () => void
  }
  updater: {
    getStatus: () => Promise<UpdateStatusSnapshot>
    checkNow: () => Promise<UpdateStatusSnapshot>
    downloadUpdate: () => Promise<UpdateStatusSnapshot>
    restartAndInstall: () => Promise<{ ok: boolean; error?: string }>
    setConfig: (config: { serverUrl?: string; autoDownload?: boolean }) => Promise<UpdateStatusSnapshot>
    onStatus: (listener: (snapshot: UpdateStatusSnapshot) => void) => () => void
  }
  hub: {
    getAuth: () => Promise<HubAuthState>
    register: (payload: {
      username: string
      password: string
      displayName?: string
    }) => Promise<HubAuthResult>
    login: (payload: { username: string; password: string }) => Promise<HubAuthResult>
    logout: () => Promise<void>
    updateProfile: (payload: { displayName: string; bio: string }) => Promise<HubAuthResult>
    listMarketPlugins: (params?: {
      q?: string
      category?: string
      sort?: 'popular' | 'newest'
      authorId?: string
    }) => Promise<MarketListResult>
    publishLocalPlugin: (payload: {
      pluginId: string
      changelog?: string
    }) => Promise<HubPublishResult>
    publishPackageFile: (payload: {
      filePath: string
      changelog?: string
    }) => Promise<HubPublishResult>
    installMarketPlugin: (pluginId: string) => Promise<PluginInstallResult>
    deleteMarketPlugin: (pluginId: string) => Promise<{ ok: boolean; error?: string }>
    listMarketPets: (params?: {
      q?: string
      tag?: string
      sort?: 'popular' | 'newest'
      authorId?: string
    }) => Promise<MarketPetListResult>
    publishMarketPet: (payload: MarketPetPublishInput) => Promise<MarketPetPublishResult>
    installMarketPet: (
      petId: string,
      options?: { activate?: boolean }
    ) => Promise<MarketPetInstallResult>
    deleteMarketPet: (petId: string) => Promise<{ ok: boolean; error?: string }>
  }
  mcp: {
    getSnapshot: () => Promise<McpServerSnapshot>
    updateConfig: (patch: {
      enabled?: boolean
      port?: number
      requireAuth?: boolean
      regenerateToken?: boolean
    }) => Promise<McpServerSnapshot>
    setToolEnabled: (exposedName: string, enabled: boolean) => Promise<McpServerSnapshot>
    setPluginToolsEnabled: (pluginId: string, enabled: boolean) => Promise<McpServerSnapshot>
    clearLogs: () => Promise<McpServerSnapshot>
    testTool: (
      exposedName: string,
      args?: Record<string, unknown>
    ) => Promise<{ ok: boolean; durationMs: number; content?: unknown[]; error?: string }>
    onStatus: (listener: (snapshot: McpServerSnapshot) => void) => () => void
    onPluginDataChanged: (
      listener: (payload: { pluginId: string; toolName: string }) => void
    ) => () => void
  }
  ai: {
    getConfig: () => Promise<AiConfigSnapshot>
    listPublicProfiles: () => Promise<AiPublicSnapshot>
    saveProfile: (input: AiProfileUpsertInput) => Promise<AiConfigSnapshot>
    deleteProfile: (profileId: string) => Promise<AiConfigSnapshot>
    setDefaultProfile: (profileId: string | null) => Promise<AiConfigSnapshot>
    testProfile: (profileIdOrDraft: string | AiProfileUpsertInput) => Promise<AiChatResponse>
    fetchModels: (profileIdOrDraft: string | AiProfileUpsertInput) => Promise<AiModelsFetchResult>
    chat: (request: AiChatRequest) => Promise<AiChatResponse>
    cancelChat: (streamId: string) => Promise<boolean>
    onStream: (listener: (event: AiChatStreamEvent) => void) => () => void
    onConfigChange: (listener: (snapshot: AiConfigSnapshot) => void) => () => void
  }
  pet: {
    getSnapshot: () => Promise<PetSnapshot>
    updateConfig: (patch: Partial<PetConfig>) => Promise<PetSnapshot>
    completeOnboarding: (enablePet: boolean) => Promise<PetSnapshot>
    sendCommand: (command: PetCommandEvent) => Promise<boolean>
    resetPosition: () => Promise<PetSnapshot>
    setIgnoreMouseEvents: (ignore: boolean) => void
    notifyPointerHeartbeat: () => void
    setOverlayActive: (active: boolean) => void
    getUiState: () => Promise<PetUiState>
    setChatOpen: (open: boolean, options?: { focus?: boolean }) => void
    toggleChat: () => void
    resizeChatWindow: (width: number, height: number) => void
    openContextMenu: (screenX?: number, screenY?: number) => void
    closeContextMenu: () => void
    resizeMenuWindow: (width: number, height: number) => void
    showBubble: (text: string, durationMs?: number) => void
    dismissBubble: () => void
    resizeBubbleWindow: (width: number, height: number) => void
    getBubbleState: () => Promise<PetBubbleState | null>
    notifyFromPlugin: (request: PetNotifyRequest) => Promise<PetNotifyResult>
    reactFromPlugin: (request: PetReactRequest) => Promise<boolean>
    getPluginStatus: (pluginId?: string) => Promise<PetPluginStatus>
    invokeBubbleAction: (bubbleId: number, actionId: string) => Promise<boolean>
    syncRuntimeState: (patch: { animState?: PetAnimState; activeExpr?: PetExpressionId }) => void
    setHeldFiles: (
      files: PetDroppedFileInfo[],
      options?: { openChat?: boolean; announce?: boolean }
    ) => void
    startDrag: () => void
    moveDrag: () => void
    endDrag: () => void
    inspectDroppedFiles: (filePaths: string[]) => Promise<PetDroppedFileInfo[]>
    readFileSnippet: (
      filePath: string,
      offset?: number,
      maxBytes?: number
    ) => Promise<PetFileReadResult>
    listDirectory: (dirPath: string, limit?: number) => Promise<PetDirListResult>
    listMcpTools: () => Promise<McpExposedToolInfo[]>
    preflightMcpTool: (
      exposedName: string,
      args?: Record<string, unknown>
    ) => Promise<PetMcpPreflightResult>
    callMcpTool: (
      exposedName: string,
      args?: Record<string, unknown>,
      options?: { skipDialogConfirm?: boolean }
    ) => Promise<PetMcpToolCallResult>
    openMainSettings: (tab?: 'pet' | 'ai' | 'mcp') => Promise<void>
    loadChatHistory: () => Promise<PetChatHistoryItem[]>
    saveChatHistory: (items: PetChatHistoryItem[]) => Promise<boolean>
    clearChatHistory: () => Promise<boolean>
    pickAndImportGlb: () => Promise<PetModelImportResult>
    importGlbFromPath: (filePath: string, displayName?: string) => Promise<PetModelImportResult>
    importGlbFromBytes: (bytes: Uint8Array, fileName: string) => Promise<PetModelImportResult>
    selectModel: (modelId: string | null) => Promise<PetSnapshot>
    deleteModel: (modelId: string) => Promise<PetSnapshot>
    onStateChange: (listener: (snapshot: PetSnapshot) => void) => () => void
    onUiStateChange: (listener: (state: PetUiState) => void) => () => void
    onBubbleChange: (listener: (bubble: PetBubbleState | null) => void) => () => void
    onHeldFilesChange: (listener: (event: PetHeldFilesEvent) => void) => () => void
    onPrompt: (listener: (event: PetPromptEvent) => void) => () => void
    onCommand: (listener: (command: PetCommandEvent) => void) => () => void
    onCursor: (listener: (cursor: PetCursorEvent) => void) => () => void
  }
  clipboard: {
    getSnapshot: () => Promise<ClipboardSnapshot>
    updateConfig: (patch: Partial<ClipboardConfig>) => Promise<ClipboardSnapshot>
    copyItem: (id: string) => Promise<{ ok: boolean; error?: string }>
    togglePin: (id: string) => Promise<ClipboardSnapshot>
    deleteItem: (id: string) => Promise<ClipboardSnapshot>
    clearUnpinned: () => Promise<ClipboardSnapshot>
    clearAll: () => Promise<ClipboardSnapshot>
    getImageDataUrl: (id: string) => Promise<string | null>
    saveImage: (id: string) => Promise<SaveBinaryFileResult>
    restoreFileSnapshot: (
      id: string,
      fileIndex: number
    ) => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>
    refreshFileStates: () => Promise<ClipboardSnapshot>
    onChange: (listener: (snapshot: ClipboardSnapshot) => void) => () => void
  }
  secrets: {
    getSnapshot: () => Promise<SecretVaultSnapshot>
    set: (scope: string, key: string, value: string) => Promise<{ ok: boolean; encrypted: boolean }>
    get: (scope: string, key: string) => Promise<string | null>
    has: (scope: string, key: string) => Promise<boolean>
    delete: (scope: string, key: string) => Promise<boolean>
    listKeys: (scope: string) => Promise<SecretKeyMeta[]>
    clearScope: (scope: string) => Promise<boolean>
  }
  storage: {
    getStats: () => Promise<PluginStorageStats>
    get: (scope: string, key: string) => Promise<PluginStorageEntry | null>
    set: (
      scope: string,
      key: string,
      value: unknown,
      meta?: PluginStorageSetMeta
    ) => Promise<PluginStorageEntry>
    delete: (scope: string, key: string) => Promise<boolean>
    clearScope: (scope: string) => Promise<boolean>
    list: (
      scope: string,
      options?: { prefix?: string; limit?: number }
    ) => Promise<PluginStorageEntry[]>
    search: (
      query: string,
      options?: { scope?: string; limit?: number }
    ) => Promise<PluginStorageSearchHit[]>
  }
  backup: {
    export: (options: BackupExportOptions) => Promise<BackupExportResult>
    pickFile: () => Promise<string | null>
    inspect: (filePath: string, passphrase?: string) => Promise<BackupInspectResult>
    import: (options: BackupImportOptions) => Promise<BackupImportResult>
  }
  transfer: {
    listTargets: (payload?: TransferPayload) => Promise<TransferTargetDescriptor[]>
    dispatch: (targetId: string, payload: TransferPayload) => Promise<TransferDispatchResult>
    handleUri: (rawUrl: string) => Promise<boolean>
    onReceived: (listener: (event: TransferReceivedEvent) => void) => () => void
  }
  jobs: {
    getSnapshot: () => Promise<JobsSnapshot>
    create: (input: BackgroundJobCreateInput) => Promise<BackgroundJobRecord>
    update: (jobId: string, patch: BackgroundJobUpdatePatch) => Promise<BackgroundJobRecord | null>
    complete: (
      jobId: string,
      result?: { summary?: string; artifacts?: BackgroundJobArtifact[] }
    ) => Promise<BackgroundJobRecord | null>
    fail: (jobId: string, error: string) => Promise<BackgroundJobRecord | null>
    cancel: (jobId: string) => Promise<boolean>
    clearFinished: () => Promise<JobsSnapshot>
    onChange: (listener: (snapshot: JobsSnapshot) => void) => () => void
  }
  launcher: {
    open: (query?: string) => void
    hide: () => void
    toggle: (query?: string) => void
    query: (rawQuery: string) => Promise<LauncherResultItem[]>
    execute: (item: LauncherResultItem) => Promise<LauncherExecuteResult>
    sendTo: (item: LauncherResultItem, targetId: string) => Promise<LauncherExecuteResult>
    onOpened: (listener: (event: { query?: string }) => void) => () => void
  }
  screenshot: {
    start: () => Promise<boolean>
    cancel: () => void
    getCapture: (displayId: string) => Promise<ScreenshotDisplayCapture | null>
    complete: (payload: ScreenshotActionPayload) => Promise<ScreenshotResult>
    getPinData: (pinId: string) => Promise<PinWindowData | null>
    resizePin: (pinId: string, width: number, height: number) => void
    closePin: (pinId: string) => void
  }
  selection: {
    trigger: () => Promise<boolean>
    hide: () => void
    getState: () => Promise<SelectionContextState | null>
    runPreset: (
      preset: 'ask' | 'explain' | 'translate' | 'summarize' | 'json' | 'codec' | 'todo',
      textOverride?: string
    ) => Promise<boolean>
    onStateChange: (listener: (state: SelectionContextState) => void) => () => void
  }
  automation: {
    getSnapshot: () => Promise<AutomationSnapshot>
    upsertRule: (
      rule: AutomationRule
    ) => Promise<{ ok: boolean; snapshot?: AutomationSnapshot; error?: string }>
    deleteRule: (ruleId: string) => Promise<AutomationSnapshot>
    runRule: (ruleId: string, sampleInput?: string) => Promise<AutomationRunLog | null>
    clearLogs: () => Promise<AutomationSnapshot>
    onChange: (listener: (snapshot: AutomationSnapshot) => void) => () => void
  }
  browser: {
    getSnapshot: () => Promise<ManagedBrowserSnapshot>
    updateConfig: (patch: { customExecutablePath?: string }) => Promise<ManagedBrowserSnapshot>
    createProfile: (input: {
      id?: string
      name: string
      description?: string
    }) => Promise<{
      ok: boolean
      profile?: ManagedBrowserProfile
      snapshot?: ManagedBrowserSnapshot
      error?: string
    }>
    deleteProfile: (
      profileId: string
    ) => Promise<{ ok: boolean; snapshot?: ManagedBrowserSnapshot; error?: string }>
    launchProfile: (
      profileId: string,
      options?: { headless?: boolean; url?: string }
    ) => Promise<{
      ok: boolean
      port?: number
      snapshot?: ManagedBrowserSnapshot
      error?: string
    }>
    stopProfile: (profileId: string) => Promise<ManagedBrowserSnapshot>
    listTabs: (
      profileId?: string
    ) => Promise<{ ok: boolean; tabs: ManagedBrowserTab[]; error?: string }>
    openPage: (
      profileId: string,
      url: string,
      options?: { headless?: boolean; waitMs?: number }
    ) => Promise<{ ok: boolean; tab?: ManagedBrowserTab; error?: string }>
    readText: (
      profileId: string,
      options?: { tabId?: string; url?: string; selector?: string; maxLength?: number }
    ) => Promise<ManagedBrowserTextResult>
    evalJs: (
      profileId: string,
      expression: string,
      options?: { tabId?: string; awaitPromise?: boolean }
    ) => Promise<ManagedBrowserEvalResult>
    click: (
      profileId: string,
      selector: string,
      options?: { tabId?: string }
    ) => Promise<{ ok: boolean; matched?: boolean; error?: string }>
    fill: (
      profileId: string,
      selector: string,
      value: string,
      options?: { tabId?: string }
    ) => Promise<{ ok: boolean; matched?: boolean; error?: string }>
    screenshot: (
      profileId: string,
      options?: { tabId?: string; fullPage?: boolean }
    ) => Promise<ManagedBrowserScreenshotResult>
    onChange: (listener: (snapshot: ManagedBrowserSnapshot) => void) => () => void
  }
}
