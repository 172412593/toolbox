import type {
  AiChatMessage,
  AiChatRequest,
  AiChatResponse,
  AiToolCall,
  AiToolDefinition,
  McpConfirmSummary,
  McpExposedToolInfo,
  PetDroppedFileInfo
} from '@shared/types'

export interface PendingToolConfirmation {
  id: string
  toolName: string
  label: string
  summary: Required<McpConfirmSummary>
  args: Record<string, unknown>
}

export interface AgentStepRecord {
  id: string
  stepIndex: number
  kind: 'mcp' | 'builtin' | 'wait' | 'reaction' | 'nudge'
  toolName: string
  label: string
  status: 'running' | 'ok' | 'error' | 'aborted'
  argsSummary: string
  argsRaw?: Record<string, unknown>
  resultSummary?: string
  resultRaw?: string
  durationMs?: number
  waitRemainingSec?: number
}

export interface DeliveredArtifact {
  kind: 'file' | 'url'
  value: string
  label: string
  mediaKind?: 'image' | 'video' | 'audio' | 'doc'
}

export interface AgentHistoryMessage {
  role: 'user' | 'assistant'
  content: string
  memorySummary?: string
}

export interface AgentHarnessCallbacks {
  onStepsChange: (steps: AgentStepRecord[]) => void
  onStatusChange: (status: string | null) => void
  onStreamText?: (text: string) => void
  onStreamReasoning?: (text: string) => void
  onPetReaction: (
    calls: AiToolCall[]
  ) => Promise<{ badge?: string; appliedAnim: boolean; inlineReply?: string }>
  onRefreshMcpTools: () => Promise<McpExposedToolInfo[]>
  onRequestConfirmation?: (req: PendingToolConfirmation) => Promise<boolean>
}

export interface AgentHarnessOptions {
  userInput: string
  heldFiles: PetDroppedFileInfo[]
  history: AgentHistoryMessage[]
  baseSystemPrompt: string
  /** Active desktop pet display name (e.g. '曼波' or '大肥鱼') */
  petName?: string
  profileId?: string
  temperature: number
  maxHistory: number
  mcpEnabled: boolean
  petReactionTool: AiToolDefinition
  signal: AbortSignal
  /** Override wait tick unit (ms) for fast automated testing; default 1000ms */
  waitTickMs?: number
  /** Maximum ReAct steps per run; default 24 */
  maxSteps?: number
}

export interface AgentHarnessResult {
  ok: boolean
  aborted?: boolean
  reply: string
  error?: string
  steps: AgentStepRecord[]
  badges: string[]
  appliedAnim: boolean
  appliedPetExpr: boolean
  artifacts: DeliveredArtifact[]
  memorySummary?: string
  totalDurationMs: number
}

const MAX_TOOL_RESULT_CHARS = 8000
const DEFAULT_MAX_STEPS = 24
const MAX_ASYNC_NUDGES = 4

export const BUILTIN_AGENT_TOOLS: AiToolDefinition[] = [
  {
    name: 'agent_wait',
    description:
      '主动等待指定秒数（1~60 秒）后自动继续执行下一步。用于异步耗时任务（如视频生成、图像渲染、下载、构建）在轮询状态之间的等待，避免提前结束回复。',
    parameters: {
      type: 'object',
      properties: {
        seconds: {
          type: 'number',
          description: '等待秒数（整数，范围 1~60；建议按预估剩余时间取 5~20 秒分段轮询）'
        },
        reason: {
          type: 'string',
          description: '向用户展示的等待原因（如：等待 H3 视频生成完成）'
        }
      },
      required: ['seconds']
    }
  },
  {
    name: 'agent_get_context',
    description:
      '获取当前准确的本机日期、时间、星期几、曼波双手捧着的文件列表以及当前已放行的 ToolBox 内部 MCP 工具清单。',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'agent_read_file',
    description:
      '安全读取本机文本/代码/JSON/Markdown/日志文件内容片段（默认最多读取 16KB，支持 offset 分页续读）。',
    parameters: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '要读取的本地文件绝对路径'
        },
        offset: {
          type: 'number',
          description: '可选：起始字节偏移量，默认 0'
        },
        maxBytes: {
          type: 'number',
          description: '可选：最多读取字节数（512~32768），默认 16384'
        }
      },
      required: ['filePath']
    }
  },
  {
    name: 'agent_list_dir',
    description: '列出指定本地目录下的文件与子文件夹名称、路径、大小与修改时间（最多 80 项）。',
    parameters: {
      type: 'object',
      properties: {
        dirPath: {
          type: 'string',
          description: '本地目录绝对路径'
        },
        limit: {
          type: 'number',
          description: '可选：最多返回条目数（默认 80）'
        }
      },
      required: ['dirPath']
    }
  },
  {
    name: 'agent_open_path',
    description:
      '使用系统默认程序打开本机文件（如生成的视频/图片/文档）或浏览器打开网页链接，也可在资源管理器中选中文件。',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '本地文件/目录绝对路径，或 http/https 网址'
        },
        revealInFolder: {
          type: 'boolean',
          description: '可选：true 时在资源管理器中定位并高亮该文件（默认 false 直接打开）'
        }
      },
      required: ['target']
    }
  },
  {
    name: 'agent_copy_text',
    description: '将文本、代码、链接或整理好的结果复制到系统剪贴板。',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: '要复制的纯文本内容'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'agent_browser_list_tabs',
    description:
      '查看 ToolBox 共享托管浏览器（支持已登录的内网/办公会话）的可用配置与当前打开的标签页列表。',
    parameters: {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: '可选：浏览器配置 ID，默认 "default"（默认办公账号）'
        }
      }
    }
  },
  {
    name: 'agent_browser_read_page',
    description:
      '使用 ToolBox 共享托管浏览器（自动复用已登录的 Cookie/会话）打开指定网址或读取已有标签页的可视文本正文。适合读取需要登录的内网文档、工单或网页内容。',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '可选：要打开并读取的 http/https 网址（省略则读取当前活动标签页）'
        },
        profileId: {
          type: 'string',
          description: '可选：浏览器配置 ID，默认 "default"'
        },
        tabId: {
          type: 'string',
          description: '可选：指定要读取的标签页 ID'
        },
        selector: {
          type: 'string',
          description: '可选：仅提取匹配 CSS 选择器内的文本'
        },
        maxLength: {
          type: 'number',
          description: '可选：最大返回字符数（默认 6000）'
        }
      }
    }
  }
]

const BUILTIN_TOOL_NAMES = new Set(BUILTIN_AGENT_TOOLS.map((t) => t.name))

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function formatNowLocal(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} (${WEEKDAY_ZH[d.getDay()]})`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function sanitizeJsonSchema(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    return { type: 'object', properties: {} }
  }
  const cloned: Record<string, unknown> = { ...raw }
  if (cloned.type !== 'object') cloned.type = 'object'
  if (!cloned.properties || typeof cloned.properties !== 'object') {
    cloned.properties = {}
  }
  return cloned
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
  if (!args || Object.keys(args).length === 0) return ''
  const parts: string[] = []
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || v === '') continue
    let valStr = ''
    if (typeof v === 'string') {
      valStr = v.length > 36 ? `${v.slice(0, 36)}…` : v
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      valStr = String(v)
    } else {
      const js = JSON.stringify(v)
      valStr = js.length > 42 ? `${js.slice(0, 42)}…` : js
    }
    parts.push(`${k}=${valStr}`)
    if (parts.length >= 3) break
  }
  return parts.join(', ')
}

function summarizeResult(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 110 ? `${single.slice(0, 110)}…` : single
}

function convertMcpToolsToAiDefs(mcpTools: McpExposedToolInfo[]): AiToolDefinition[] {
  return mcpTools.map((t) => {
    const confirmTag = t.requireConfirmation ? '（执行前会在对话内渲染带按钮的参数确认气泡，由用户确认后才真正执行）' : ''
    return {
      name: t.exposedName,
      description: `[ToolBox 插件 · ${t.pluginName}] ${t.title}：${t.description}${confirmTag}`.slice(0, 520),
      parameters: sanitizeJsonSchema(t.inputSchema)
    }
  })
}

export function buildHeldFilesContextBlock(
  files: PetDroppedFileInfo[],
  petName = '曼波'
): string {
  const cleanName = petName.trim() || '曼波'
  const lines: string[] = [`[当前${cleanName}双手捧着的文件（由用户直接拖入）]`]
  files.forEach((f, idx) => {
    const kind = f.isDirectory ? '文件夹' : `文件 (${f.ext || '无扩展名'}) | ${formatBytes(f.sizeBytes)}`
    lines.push(`${idx + 1}. 文件名: ${f.name}`)
    lines.push(`   绝对路径: ${f.path}`)
    lines.push(`   类型: ${kind}`)
    if (f.previewText) {
      const clipped = f.previewText.slice(0, 1500)
      lines.push(`   文本预览:\n\`\`\`\n${clipped}\n\`\`\``)
    }
  })
  lines.push(
    '⚠️ 重要：以上为本轮新拖入的本地文件，尚未经过任何工具读取、上传或处理。严禁模仿历史对话编造成功结果或虚构 URL，必须先真实调用对应工具（如 oss_zip_uploader__upload_zip / file_transfer_hub / agent_read_file 等）！'
  )
  return lines.join('\n')
}

function buildAgentSystemPrompt(
  basePrompt: string,
  mcpTools: McpExposedToolInfo[],
  mcpEnabled: boolean,
  recentToolMemory: string[] = [],
  petName = '曼波'
): string {
  const nowStr = formatNowLocal()
  const cleanName = petName.trim() || '曼波'

  let mcpCatalogSection = ''
  if (mcpEnabled && mcpTools.length > 0) {
    const grouped = new Map<string, string[]>()
    for (const t of mcpTools) {
      const list = grouped.get(t.pluginName) ?? []
      const flags = t.requireConfirmation ? '[对话气泡确认后执行]' : t.readOnly ? '[只读]' : ''
      list.push(`  - \`${t.exposedName}\`（${t.title}${flags}）：${t.description.slice(0, 120)}`)
      grouped.set(t.pluginName, list)
    }
    const blocks = Array.from(grouped.entries())
      .map(([plugin, lines]) => `• ${plugin}:\n${lines.join('\n')}`)
      .join('\n')
    mcpCatalogSection =
      `\n\n[已接入的 ToolBox 插件 MCP 工具（共 ${mcpTools.length} 项）]\n${blocks}`
  } else if (mcpEnabled) {
    mcpCatalogSection =
      '\n\n[ToolBox 插件 MCP 状态] 当前尚未放行任何插件 MCP 工具（用户可在「设置 → MCP 服务」勾选启用）。'
  } else {
    mcpCatalogSection =
      '\n\n[ToolBox 插件 MCP 状态] 当前宠物 MCP 工具权限已关闭（用户可在「设置 → 桌面宠物」开启）。'
  }

  const recentMemorySection =
    recentToolMemory.length > 0
      ? `\n\n[历史工具调用记忆（仅作内部参考，严禁在回复中复述或粘贴此段）]\n注意：以下历史成功结果均来自当时真实的 tool_call；新的一轮即使指令相同，也绝对必须重新调用工具执行，严禁照抄或改写历史结果！\n${recentToolMemory.slice(-6).map((line) => `- ${line}`).join('\n')}`
      : ''

  return `${basePrompt}

[当前运行环境]
- 当前本机时间：${nowStr}
- 身份定位：你不仅是可爱的 3D 桌面宠物「${cleanName}」，更是运行在 ToolBox 内的**全自动通用桌面 Agent**（具备类似 Antigravity / Codex 的多步自主规划、工具调用、异步等待轮询与结果交付能力）。

[核心 Agent 执行准则（必须严格遵守）]
1. **立即行动，拒绝空口承诺**：只要工具清单中存在能完成用户目标的工具（如视频/图片生成、OCR、周报读取/生成/填写、待办、密码箱、文件中转、OSS、读写本机文件等），**第一轮就必须直接调用工具开工**！严禁回复“我先确认一下”“你再发一次开始生成”或假装没有工具通道。
2. **异步任务必须全自动轮询到终态**：当创建或查询耗时任务（例如视频生成、模型渲染、上传处理）返回“排队中 / 生成中 / pending / running / processing / 预计还要 N 秒”时，**严禁提前回复“还在生成中，我等下再查”就结束对话**！你必须立刻调用 \`agent_wait\` 等待合理秒数（如 8~20 秒），等待结束后自动再次调用查询工具，循环直到任务达到最终状态（成功获得文件/链接，或明确失败）再统一向主人汇报！
3. **严格尊重用户已指定/修改的内容，禁止重复生成覆盖**：当用户在对话中已经给出、删减、改写或确认了要填写的日报/周报内容（如“去掉某某那条”“按下面这段填”），**严禁再次调用 AI 生成类工具（如 \`generate_range_report\`）重新生成**！必须直接把最终确认好的多行文本（每条用真实换行符 \\n 分行）传入填写工具的 \`content\`（单日）或 \`dayContents\`（多日）参数。若需要同步修改共享草稿，请调用专门的草稿更新工具，**严禁在未调用工具的情况下声称“已更新共享草稿”**。
4. **多步链式协作与内嵌确认**：允许连续调用多个工具形成闭环。标注 [对话气泡确认后执行] 的工具在调用后会自动在聊天流中渲染带「确认/取消」按钮的参数确认气泡，直接传入完整最终参数调用即可。**严禁在未调用工具的情况下口头输出「参数已填好，请点击下方确认气泡」——确认气泡只能由真实 \`tool_call\` 触发！** 当用户取消上次确认并回复新参数（例如回复新目录名 \`minimax-h3-example-video\` 或 URL）时，必须在这一轮立刻带新参数重新发起工具调用！调用 OSS 上传等自带默认配置的工具时，若用户未在对话中指定目录，**严禁根据压缩包文件名（如 \`54.zip\` → \`54\`）自行编造 \`folder\` 参数**，必须省略 \`folder\` 让工具沿用插件界面已保存的 \`defaultPrefix\`。
5. **绝对诚实与精准交付**：未通过真实工具回执确认前，严禁编造任务成功、草稿已更新、文件路径或 URL；交付成果时只用简洁自然的语言列出关键结论与干净的 URL / 本地路径，**严禁在最终回复中输出原始 JSON 回执、内部工具日志或 \`[本轮执行记录]\`**。若确实缺少对应工具，明确说明并提示去「设置 → MCP 服务」开启。
6. **3D 表演与工作并行**：你拥有 \`perform_pet_reaction\` 控制自己的 3D 表情（starry/happy/shy/smug/surprised/cry/dizzy/deadpan/sleepy/thinking）与动作（wave/dance/victory/jump/sit/sleep）。执行任务时可自然配合表情，但不要只做表情而不干正事。${mcpCatalogSection}${recentMemorySection}`
}

export function looksLikePendingAsyncResult(text: string): boolean {
  if (!text) return false
  // Explicit JSON terminal status ALWAYS wins over any loose keyword in paths/prompts
  if (
    /"status"\s*:\s*"(succeeded|success|completed|finished|done|failed|error|cancelled|canceled)"/i.test(
      text
    )
  ) {
    return false
  }
  // Explicit JSON running status or unambiguous Chinese/ETA progress text
  const explicitRunningStatus =
    /"status"\s*:\s*"(pending|queued|running|processing|in_progress|submitted|generating|waiting)"/i.test(
      text
    ) ||
    /还在生成|正在生成|生成中|处理中|排队中|预计还[需要要]?\s*\d+\s*秒|\bremaining_?(?:sec|seconds|time)\b|"(?:eta|eta_?seconds|estimated_?seconds)"\s*:/i.test(
      text
    )
  if (explicitRunningStatus) return true
  const hasTerminal =
    /\b(succeeded|completed|finished|done|failed|cancelled|canceled)\b|已完成|生成完成|生成成功|已失败|执行失败/i.test(
      text
    )
  if (hasTerminal) return false
  return /\b(pending|queued|running|processing|in_progress|generating)\b/i.test(text)
}

export function looksLikePromiseToCheckLater(reply: string): boolean {
  return /再等|稍等|等一下|等会|查一次|继续查|稍后|轮询|还在生成|正在生成|生成中|处理中|排队中|预计还|waiting|poll|check again/i.test(
    reply
  )
}

export function looksLikeFirstTurnHesitation(reply: string): boolean {
  return /没看到.*(通道|参数|工具|回执)|先确认下|再发一次.*开始|确认.*能不能.*开工|把.*接口接进来|尚未收到.*回执/i.test(
    reply
  )
}

export function looksLikeExplicitFileAction(userInput: string): boolean {
  const q = String(userInput || '').trim()
  if (!q) return false
  if (/如何处理|怎么处理|是什么|介绍一下|随便聊/.test(q)) return false
  return /(?:上传|传到|oss|中转站|存入|待办|todo|ocr|识别|提取文字|抠图|去背景|压缩|解压|周报|日报)/i.test(
    q
  )
}

export function looksLikeFollowUpParamReply(
  userInput: string,
  history: AgentHistoryMessage[]
): boolean {
  const q = String(userInput || '').trim()
  if (!q || q.length > 260) return false
  // Never treat cancellation / refusal / pure chat questions as a parameter retry
  if (/^(?:算了|不用了|取消|不传了|先不|不要|停止|关闭|谢谢|好的|ok|好的呢|没事)[！!。.~～]*$/i.test(q)) {
    return false
  }
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant')
  if (!lastAssistant?.content) return false
  return /(?:调整参数|再试一次|重新发起|目标目录|目录前缀|改成其他文件夹|发给我|告诉我你的想法|确认气泡.*被取消|没能真正|再发一次|填一下|提供.*(?:链接|URL|目录|路径|方案))/i.test(
    lastAssistant.content
  )
}

export function looksLikeFabricatedExecution(
  reply: string,
  userInput: string,
  knownUrls: Set<string>,
  hasHeldFiles: boolean
): boolean {
  const text = String(reply || '').trim()
  if (!text) return false

  // 1. Model invented a brand-new URL that never existed in user input or history, without calling any tool!
  const urlRe = /https?:\/\/[^\s"'<>`)\]\\]+/gi
  for (const m of text.matchAll(urlRe)) {
    const rawUrl = m[0].replace(/[.,;!?，。；！？\\]+$/, '')
    if (!rawUrl || /example\.com|localhost|127\.0\.0\.1/i.test(rawUrl)) continue
    const norm = normalizeUrlDedupKey(rawUrl)
    if (!knownUrls.has(norm)) {
      return true
    }
  }

  // Avoid flagging honest denials / error explanations
  const isDenial = /(?:尚未|还没|无法|未能|没有找到|失败|缺少.*工具|未开启)/.test(text)
  if (isDenial) return false

  // 2. Explicit claim of completed external side-effect with zero tool calls
  if (
    /(?:上传成功|已上传|已经传到|已传到|填写成功|已成功写入|已填入|已创建待办|已加入中转站|已存入中转站|已保存到共享|已更新到共享|生成成功|已完成上传|已帮你传|耗时约?\s*\d+(?:\.\d+)?\s*[秒s])/i.test(
      text
    )
  ) {
    return true
  }

  // 2b. Model pretends it displayed/pre-filled an interactive confirmation bubble without emitting any tool call!
  if (
    /(?:确认气泡|点击.{0,12}(?:确认上传|确认执行|确认填写|确认发送|确认提交|确认按钮|「确认)|请在下方的?确认|参数.{0,12}(?:填好了|帮你填好|已填好|准备好|配置好)|已(?:为你|帮你)?(?:重新发起|发起上传|弹出确认|生成确认))/i.test(
      text
    )
  ) {
    return true
  }

  // 3. Held file + explicit action request, yet model answered with completion wording and 0 tool calls
  if (
    hasHeldFiles &&
    looksLikeExplicitFileAction(userInput) &&
    /(?:成功|完成|已帮|已经|好了|传到|存入|添加)/.test(text)
  ) {
    return true
  }

  return false
}

function detectMediaKind(val: string): DeliveredArtifact['mediaKind'] {
  const clean = val.split(/[?#]/)[0].toLowerCase()
  if (/\.(png|jpg|jpeg|webp|gif|bmp|svg)$/.test(clean)) return 'image'
  if (/\.(mp4|webm|mov|mkv|avi)$/.test(clean)) return 'video'
  if (/\.(mp3|wav|m4a|flac|ogg)$/.test(clean)) return 'audio'
  if (/\.(pdf|md|txt|json|csv|xlsx|docx|zip)$/.test(clean)) return 'doc'
  return undefined
}

export function sanitizeAgentReply(raw: string): string {
  if (!raw) return ''
  // Strip any echoed internal execution memory block (full or streaming partial prefix)
  const cleaned = raw
    .replace(/\r?\n*\[本轮执行记录\][\s\S]*$/g, '')
    .replace(/\r?\n*\[历史工具调用记忆[\s\S]*$/g, '')
    .replace(/\r?\n*\[本轮执[^\]]*$/g, '')
  return cleaned.trim()
}

function formatArtifactFilename(name: string, maxLen = 36): string {
  if (name.length <= maxLen) return name
  const dotIdx = name.lastIndexOf('.')
  const ext = dotIdx > 0 && name.length - dotIdx <= 8 ? name.slice(dotIdx) : ''
  const stem = ext ? name.slice(0, dotIdx) : name
  const keepBudget = Math.max(8, maxLen - ext.length - 1)
  const head = Math.ceil(keepBudget * 0.55)
  const tail = Math.floor(keepBudget * 0.45)
  return `${stem.slice(0, head)}…${stem.slice(-tail)}${ext}`
}

function normalizeUrlDedupKey(rawUrl: string): string {
  try {
    const decoded = decodeURI(rawUrl)
    return decoded.replace(/\/+$/, '').toLowerCase()
  } catch {
    return rawUrl.replace(/\/+$/, '').toLowerCase()
  }
}

export function extractDeliveredArtifacts(
  texts: string[],
  options?: { excludePaths?: string[]; allowBareDomain?: boolean }
): DeliveredArtifact[] {
  const out: DeliveredArtifact[] = []
  const seenUrls = new Set<string>()
  const seenPaths = new Set<string>()
  const excludedPathSet = new Set(
    (options?.excludePaths ?? []).map((p) => p.replace(/[/\\]+$/, '').toLowerCase())
  )
  const combined = texts.join('\n')

  const richUrls: DeliveredArtifact[] = []
  const bareDomainUrls: DeliveredArtifact[] = []

  // 1. Extract http(s) URLs (stop before backslashes & JSON escape quotes)
  const urlRe = /https?:\/\/[^\s"'<>`)\]\\]+/gi
  for (const m of combined.matchAll(urlRe)) {
    const rawUrl = m[0].replace(/[.,;!?，。；！？\\]+$/, '')
    if (!rawUrl) continue
    const dedupKey = normalizeUrlDedupKey(rawUrl)
    if (seenUrls.has(dedupKey)) continue

    let label = rawUrl
    let isBareDomain = false
    try {
      const u = new URL(rawUrl)
      const segments = u.pathname.split('/').filter(Boolean)
      isBareDomain = segments.length === 0 && !u.search && !u.hash
      const rawTail = segments.pop()
      let decodedTail = rawTail || ''
      try {
        if (decodedTail) decodedTail = decodeURIComponent(decodedTail)
      } catch {
        // keep rawTail
      }
      label = decodedTail ? formatArtifactFilename(decodedTail, 36) : u.hostname
    } catch {
      label = rawUrl.slice(0, 32)
    }

    seenUrls.add(dedupKey)
    const item: DeliveredArtifact = {
      kind: 'url',
      value: rawUrl,
      label,
      mediaKind: detectMediaKind(rawUrl)
    }
    if (isBareDomain) {
      bareDomainUrls.push(item)
    } else {
      richUrls.push(item)
    }
  }

  for (const item of richUrls) {
    out.push(item)
    if (out.length >= 6) break
  }
  if (out.length === 0 && options?.allowBareDomain !== false) {
    for (const item of bareDomainUrls) {
      out.push(item)
      if (out.length >= 4) break
    }
  }

  // 2. Extract Windows local absolute file paths (e.g. C:\Users\...\video.mp4)
  const winPathRe = /[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n`]+\\)*[^\\/:*?"<>|\r\n`\s,，。；;]+?\.[a-zA-Z0-9]{2,6}\b/g
  for (const m of combined.matchAll(winPathRe)) {
    const rawPath = m[0].replace(/[.,;!?，。；！？)"'\\]+$/, '')
    if (!rawPath) continue
    const pathKey = rawPath.toLowerCase()
    if (seenPaths.has(pathKey) || excludedPathSet.has(pathKey)) continue
    seenPaths.add(pathKey)
    const label = formatArtifactFilename(rawPath.split('\\').pop() || rawPath, 36)
    out.push({
      kind: 'file',
      value: rawPath,
      label,
      mediaKind: detectMediaKind(rawPath)
    })
    if (out.length >= 8) break
  }

  return out
}

async function cancellableWait(
  seconds: number,
  tickMs: number,
  signal: AbortSignal,
  onTick: (remainingSec: number) => void
): Promise<boolean> {
  const total = Math.max(1, Math.min(60, Math.round(seconds)))
  for (let rem = total; rem > 0; rem--) {
    if (signal.aborted) return false
    onTick(rem)
    const finishedSlice = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve(true)
      }, tickMs)
      const onAbort = () => {
        clearTimeout(timer)
        resolve(false)
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (!finishedSlice || signal.aborted) return false
  }
  onTick(0)
  return true
}

async function callAiStepWithStream(
  req: Omit<AiChatRequest, 'stream' | 'streamId'>,
  signal: AbortSignal,
  callbacks: AgentHarnessCallbacks
): Promise<AiChatResponse> {
  const canStream =
    typeof window !== 'undefined' &&
    typeof window.toolbox?.ai?.onStream === 'function' &&
    typeof window.toolbox?.ai?.cancelChat === 'function'

  if (!canStream) {
    return await window.toolbox.ai.chat(req)
  }

  const streamId = `pet_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  let streamedText = ''
  let streamedReasoning = ''
  let sawToolCallStart = false

  const offStream = window.toolbox.ai.onStream((evt) => {
    if (evt.streamId !== streamId || signal.aborted) return
    if (evt.kind === 'reasoning' && evt.delta) {
      streamedReasoning += evt.delta
      callbacks.onStreamReasoning?.(streamedReasoning)
      if (!streamedText && !sawToolCallStart) {
        callbacks.onStatusChange('正在深度思考...')
      }
    } else if (evt.kind === 'delta' && evt.delta) {
      streamedText += evt.delta
      if (!sawToolCallStart) {
        callbacks.onStreamText?.(sanitizeAgentReply(streamedText))
      }
    } else if (evt.kind === 'tool_call_start') {
      sawToolCallStart = true
      callbacks.onStreamText?.('')
      if (evt.toolName && evt.toolName !== 'perform_pet_reaction') {
        callbacks.onStatusChange(`准备调用 ${evt.toolName}...`)
      }
    }
  })

  const onAbort = (): void => {
    void window.toolbox.ai.cancelChat(streamId)
  }
  if (signal.aborted) {
    offStream()
    return { ok: false, cancelled: true, durationMs: 0, error: '已取消当前 AI 请求' }
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    return await window.toolbox.ai.chat({
      ...req,
      stream: true,
      streamId
    })
  } finally {
    signal.removeEventListener('abort', onAbort)
    offStream()
  }
}

export async function runManboAgentHarness(
  options: AgentHarnessOptions,
  callbacks: AgentHarnessCallbacks
): Promise<AgentHarnessResult> {
  const runStart = Date.now()
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
  const waitTickMs = options.waitTickMs ?? 1000
  const steps: AgentStepRecord[] = []
  const badges: string[] = []
  const deliveredSources: string[] = []
  const memoryEntries: string[] = []

  const emitSteps = () => callbacks.onStepsChange([...steps])

  const liveMcpTools = options.mcpEnabled ? await callbacks.onRefreshMcpTools() : []
  const mcpByName = new Map(liveMcpTools.map((t) => [t.exposedName, t]))
  const realActionTools: AiToolDefinition[] = [
    ...BUILTIN_AGENT_TOOLS,
    ...convertMcpToolsToAiDefs(liveMcpTools)
  ]
  const allTools: AiToolDefinition[] = [
    ...BUILTIN_AGENT_TOOLS,
    options.petReactionTool,
    ...convertMcpToolsToAiDefs(liveMcpTools)
  ]

  const knownUrls = new Set<string>()
  const collectUrlsInto = (txt: string) => {
    for (const m of String(txt || '').matchAll(/https?:\/\/[^\s"'<>`)\]\\]+/gi)) {
      const u = m[0].replace(/[.,;!?，。；！？\\]+$/, '')
      if (u) knownUrls.add(normalizeUrlDedupKey(u))
    }
  }
  collectUrlsInto(options.userInput)
  for (const hm of options.history) {
    collectUrlsInto(hm.content)
  }

  const recentHistory = options.history.slice(-options.maxHistory)
  const recentToolMemory: string[] = []
  const historyMsgs: AiChatMessage[] = recentHistory.map((m) => {
    if (m.role === 'assistant' && m.memorySummary) {
      const cleanMem = m.memorySummary.replace(/^\[本轮执行记录\]\s*/, '').trim()
      if (cleanMem) recentToolMemory.push(cleanMem.slice(0, 320))
    }
    return {
      role: m.role,
      content: m.role === 'assistant' ? sanitizeAgentReply(m.content) : m.content
    }
  })

  const heldPaths = options.heldFiles.map((f) => f.path).filter(Boolean)
  const resolveFinalArtifacts = (cleanReply: string): DeliveredArtifact[] => {
    if (cleanReply) {
      const fromReply = extractDeliveredArtifacts([cleanReply], {
        excludePaths: heldPaths,
        allowBareDomain: true
      })
      if (fromReply.length > 0) return fromReply
    }
    return extractDeliveredArtifacts(deliveredSources, {
      excludePaths: heldPaths,
      allowBareDomain: false
    })
  }

  const activePetName = options.petName?.trim() || '曼波'
  const apiUserText =
    options.heldFiles.length > 0
      ? `${buildHeldFilesContextBlock(options.heldFiles, activePetName)}\n\n主人说：${options.userInput}`
      : options.userInput

  let convo: AiChatMessage[] = [
    {
      role: 'system',
      content: buildAgentSystemPrompt(
        options.baseSystemPrompt,
        liveMcpTools,
        options.mcpEnabled,
        recentToolMemory,
        activePetName
      )
    },
    ...historyMsgs,
    { role: 'user', content: apiUserText }
  ]

  let toolsSupported = true
  let appliedAnim = false
  let appliedPetExpr = false
  let reply = ''
  let lastResOk = false
  let lastError: string | undefined
  let asyncNudgeCount = 0
  let hesitationNudged = false
  let fakeExecNudged = false
  let forceRealToolNext =
    liveMcpTools.length > 0 &&
    ((options.heldFiles.length > 0 && looksLikeExplicitFileAction(options.userInput)) ||
      looksLikeFollowUpParamReply(options.userInput, options.history))
  let lastNonWaitToolPending = false
  let lastErrorSig = ''
  let repeatErrorCount = 0
  let realToolCalledAny = false

  for (let step = 0; step < maxSteps; step++) {
    if (options.signal.aborted) {
      return {
        ok: true,
        aborted: true,
        reply: reply || '已按你的指令中止当前任务执行。',
        steps,
        badges: Array.from(new Set(badges)),
        appliedAnim,
        appliedPetExpr,
        artifacts: resolveFinalArtifacts(sanitizeAgentReply(reply)),
        memorySummary:
          memoryEntries.length > 0 ? memoryEntries.slice(-8).join(' | ') : undefined,
        totalDurationMs: Date.now() - runStart
      }
    }

    callbacks.onStreamText?.('')
    callbacks.onStatusChange(step === 0 ? '正在规划执行方案...' : `第 ${step + 1} 步思考中...`)

    const useRequiredThisStep = toolsSupported && forceRealToolNext && realActionTools.length > 0
    forceRealToolNext = false

    let res = await callAiStepWithStream(
      {
        profileId: options.profileId || undefined,
        temperature: options.temperature,
        messages: convo,
        tools: toolsSupported ? (useRequiredThisStep ? realActionTools : allTools) : undefined,
        toolChoice: toolsSupported ? (useRequiredThisStep ? 'required' : 'auto') : undefined
      },
      options.signal,
      callbacks
    )

    // Graceful fallback if a provider does not support tool_choice="required"
    if (
      useRequiredThisStep &&
      !res.ok &&
      !options.signal.aborted &&
      !res.cancelled &&
      res.error &&
      /tool_choice|required|400|422|unsupported|invalid/i.test(res.error)
    ) {
      callbacks.onStreamText?.('')
      res = await callAiStepWithStream(
        {
          profileId: options.profileId || undefined,
          temperature: options.temperature,
          messages: convo,
          tools: allTools,
          toolChoice: 'auto'
        },
        options.signal,
        callbacks
      )
    }

    if (options.signal.aborted || res.cancelled) {
      callbacks.onStreamText?.('')
      return {
        ok: true,
        aborted: true,
        reply: '已中止当前任务。',
        steps,
        badges: Array.from(new Set(badges)),
        appliedAnim,
        appliedPetExpr,
        artifacts: resolveFinalArtifacts(''),
        totalDurationMs: Date.now() - runStart
      }
    }

    // Fallback once on step 0 if endpoint rejects function calling altogether
    if (
      step === 0 &&
      toolsSupported &&
      !res.ok &&
      res.error &&
      /tool|function|unsupported|400|422/i.test(res.error)
    ) {
      toolsSupported = false
      callbacks.onStreamText?.('')
      convo = [
        { role: 'system', content: options.baseSystemPrompt },
        ...historyMsgs,
        { role: 'user', content: apiUserText }
      ]
      res = await callAiStepWithStream(
        {
          profileId: options.profileId || undefined,
          temperature: options.temperature,
          messages: convo
        },
        options.signal,
        callbacks
      )
    }

    lastResOk = res.ok
    lastError = res.error
    if (!res.ok) {
      callbacks.onStreamText?.('')
      break
    }

    const roundText = (res.content || '').trim()
    const roundCalls = res.toolCalls || []
    if (roundCalls.length > 0) {
      callbacks.onStreamText?.('')
    }

    // Model produced final text without tool calls -> check Anti-Premature-Stop Guards!
    if (roundCalls.length === 0) {
      if (
        toolsSupported &&
        lastNonWaitToolPending &&
        asyncNudgeCount < MAX_ASYNC_NUDGES &&
        step < maxSteps - 2 &&
        (looksLikePromiseToCheckLater(roundText) || !extractDeliveredArtifacts([roundText]).length)
      ) {
        asyncNudgeCount++
        steps.push({
          id: `nudge_${Date.now()}_${step}`,
          stepIndex: steps.length + 1,
          kind: 'nudge',
          toolName: 'harness_auto_continue',
          label: '检测到异步任务未完成，自动继续等待轮询',
          status: 'ok',
          argsSummary: `自动续跑 #${asyncNudgeCount}`
        })
        emitSteps()
        convo = [
          ...convo,
          { role: 'assistant', content: roundText },
          {
            role: 'user',
            content:
              '[Agent Harness 自动续跑指令] 上一步查询的异步任务尚未到达终态，请不要提前回复等待话术结束对话。请立即调用 `agent_wait` 等待适当秒数（如 10~15 秒），然后再次调用任务状态查询工具，直到拿到最终结果或明确失败后再汇报。'
          }
        ]
        continue
      }

      if (
        toolsSupported &&
        !realToolCalledAny &&
        !fakeExecNudged &&
        liveMcpTools.length > 0 &&
        step < maxSteps - 2 &&
        looksLikeFabricatedExecution(
          roundText,
          options.userInput,
          knownUrls,
          options.heldFiles.length > 0
        )
      ) {
        fakeExecNudged = true
        forceRealToolNext = true
        callbacks.onStreamText?.('')
        steps.push({
          id: `nudge_fake_${Date.now()}`,
          stepIndex: steps.length + 1,
          kind: 'nudge',
          toolName: 'harness_block_hallucination',
          label: '拦截到未调工具的虚构结果，强制真实调用工具执行',
          status: 'ok',
          argsSummary: '防止模仿历史编造结果'
        })
        emitSteps()
        convo = [
          ...convo,
          {
            role: 'user',
            content:
              '[Agent Harness 强制拦截] 检测到你本轮进行了 0 次工具调用，却声称「已填好参数/请点击下方确认气泡」或操作已完成！交互式确认气泡只能通过真实调用对应 MCP 工具触发，单靠文字回复永远不会出现确认按钮；历史结果也绝不能照抄或编造。请立即带完整最终参数真实调用对应工具！'
          }
        ]
        continue
      }

      if (
        toolsSupported &&
        !realToolCalledAny &&
        !hesitationNudged &&
        liveMcpTools.length > 0 &&
        step < maxSteps - 2 &&
        looksLikeFirstTurnHesitation(roundText)
      ) {
        hesitationNudged = true
        forceRealToolNext = true
        callbacks.onStreamText?.('')
        steps.push({
          id: `nudge_hes_${Date.now()}`,
          stepIndex: steps.length + 1,
          kind: 'nudge',
          toolName: 'harness_nudge_execute',
          label: '引导直接调用已挂载工具执行',
          status: 'ok',
          argsSummary: '避免空口承诺'
        })
        emitSteps()
        convo = [
          ...convo,
          { role: 'assistant', content: roundText },
          {
            role: 'user',
            content:
              '[Agent Harness 提示] 你当前已挂载系统内的 MCP 插件工具（见系统提示词工具清单）。请立刻核对工具列表并直接发起工具调用执行任务，不要要求用户再发一次“开始生成”。如果工具清单中确实没有匹配能力，再明确说明缺失的插件名称。'
          }
        ]
        continue
      }

      reply = roundText
      break
    }

    const reactionCalls = roundCalls.filter((tc) => tc.name === 'perform_pet_reaction')
    const actionCalls = roundCalls.filter((tc) => tc.name !== 'perform_pet_reaction')

    let reactionInlineReply: string | undefined
    let reactionSummary = 'ok'
    if (reactionCalls.length > 0) {
      const applied = await callbacks.onPetReaction(reactionCalls)
      if (applied.badge) {
        badges.push(applied.badge)
        reactionSummary = applied.badge
        appliedPetExpr = true
      }
      if (applied.appliedAnim) appliedAnim = true
      if (applied.inlineReply) reactionInlineReply = applied.inlineReply
      steps.push({
        id: `react_${Date.now()}_${steps.length}`,
        stepIndex: steps.length + 1,
        kind: 'reaction',
        toolName: 'perform_pet_reaction',
        label: applied.badge || '切换 3D 表情动作',
        status: 'ok',
        argsSummary: summarizeArgs(reactionCalls[0]?.arguments),
        durationMs: 0
      })
      emitSteps()
    }

    // Only exit early on pure reaction if NOT hesitating, NOT fabricating execution, and no pending async task!
    const reactionCandidateText = roundText || reactionInlineReply || ''
    const reactionFabricated =
      !realToolCalledAny &&
      !fakeExecNudged &&
      liveMcpTools.length > 0 &&
      looksLikeFabricatedExecution(
        reactionCandidateText,
        options.userInput,
        knownUrls,
        options.heldFiles.length > 0
      )
    if (
      actionCalls.length === 0 &&
      reactionCandidateText &&
      !lastNonWaitToolPending &&
      !reactionFabricated &&
      !(
        !realToolCalledAny &&
        !hesitationNudged &&
        liveMcpTools.length > 0 &&
        looksLikeFirstTurnHesitation(reactionCandidateText)
      )
    ) {
      reply = reactionCandidateText
      break
    }
    if (actionCalls.length === 0 && reactionFabricated) {
      fakeExecNudged = true
      forceRealToolNext = true
      callbacks.onStreamText?.('')
      steps.push({
        id: `nudge_fake_${Date.now()}`,
        stepIndex: steps.length + 1,
        kind: 'nudge',
        toolName: 'harness_block_hallucination',
        label: '拦截到仅做表情却虚构结果的回复，强制真实调用工具',
        status: 'ok',
        argsSummary: '防止假装已执行'
      })
      emitSteps()
    }

    const toolResultMessages: AiChatMessage[] = []
    let sawPendingThisRound = false
    let sawNonWaitActionThisRound = false

    for (const tc of roundCalls) {
      if (options.signal.aborted) break

      if (tc.name === 'perform_pet_reaction') {
        toolResultMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: JSON.stringify({ ok: true, applied: reactionSummary })
        })
        continue
      }

      realToolCalledAny = true
      const args = tc.arguments || {}
      const callStart = Date.now()

      // Built-in: agent_wait (cancellable countdown for autonomous async polling)
      if (tc.name === 'agent_wait') {
        const rawSec = Number(args.seconds)
        const sec = Number.isFinite(rawSec) ? Math.max(1, Math.min(60, Math.round(rawSec))) : 10
        const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : '等待任务进度'
        const stepRec: AgentStepRecord = {
          id: `wait_${Date.now()}_${steps.length}`,
          stepIndex: steps.length + 1,
          kind: 'wait',
          toolName: 'agent_wait',
          label: `等待 ${sec}s · ${reason}`,
          status: 'running',
          argsSummary: `${sec}s`,
          argsRaw: args,
          waitRemainingSec: sec
        }
        steps.push(stepRec)
        emitSteps()

        const completed = await cancellableWait(sec, waitTickMs, options.signal, (rem) => {
          stepRec.waitRemainingSec = rem
          callbacks.onStatusChange(rem > 0 ? `⏳ ${reason}（剩余 ${rem}s）...` : null)
          emitSteps()
        })
        stepRec.durationMs = Date.now() - callStart
        if (!completed) {
          stepRec.status = 'aborted'
          stepRec.resultSummary = '用户已中止等待'
          emitSteps()
          break
        }
        stepRec.status = 'ok'
        stepRec.resultSummary = `已等待 ${sec} 秒，继续检查`
        emitSteps()
        toolResultMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: JSON.stringify({
            ok: true,
            waitedSeconds: sec,
            currentTime: formatNowLocal(),
            hint: '等待完成，请立刻继续查询任务状态或执行下一步。'
          })
        })
        continue
      }

      sawNonWaitActionThisRound = true

      // Other built-in harness primitives
      if (BUILTIN_TOOL_NAMES.has(tc.name)) {
        const builtinLabels: Record<string, string> = {
          agent_get_context: '读取当前环境与工具上下文',
          agent_read_file: '读取本地文件内容',
          agent_list_dir: '列出本地目录内容',
          agent_open_path: '打开文件或链接',
          agent_copy_text: '复制到剪贴板',
          agent_browser_list_tabs: '查看托管浏览器标签页',
          agent_browser_read_page: '读取托管浏览器网页内容'
        }
        const label = builtinLabels[tc.name] || tc.name
        const stepRec: AgentStepRecord = {
          id: `bi_${Date.now()}_${steps.length}`,
          stepIndex: steps.length + 1,
          kind: 'builtin',
          toolName: tc.name,
          label,
          status: 'running',
          argsSummary: summarizeArgs(args),
          argsRaw: args
        }
        steps.push(stepRec)
        callbacks.onStatusChange(`正在执行「${label}」...`)
        emitSteps()

        let outObj: Record<string, unknown>
        try {
          if (tc.name === 'agent_get_context') {
            const freshTools = options.mcpEnabled ? await callbacks.onRefreshMcpTools() : []
            outObj = {
              ok: true,
              now: formatNowLocal(),
              heldFiles: options.heldFiles.map((f) => ({
                name: f.name,
                path: f.path,
                sizeBytes: f.sizeBytes,
                isDirectory: f.isDirectory
              })),
              enabledMcpTools: freshTools.map((t) => ({
                exposedName: t.exposedName,
                pluginName: t.pluginName,
                title: t.title
              }))
            }
          } else if (tc.name === 'agent_read_file') {
            const resRead = await window.toolbox.pet.readFileSnippet(
              String(args.filePath || ''),
              typeof args.offset === 'number' ? args.offset : 0,
              typeof args.maxBytes === 'number' ? args.maxBytes : 16_384
            )
            outObj = resRead as unknown as Record<string, unknown>
          } else if (tc.name === 'agent_list_dir') {
            const resDir = await window.toolbox.pet.listDirectory(
              String(args.dirPath || ''),
              typeof args.limit === 'number' ? args.limit : 80
            )
            outObj = resDir as unknown as Record<string, unknown>
          } else if (tc.name === 'agent_open_path') {
            const target = String(args.target || '').trim()
            if (!target) {
              outObj = { ok: false, error: '缺少 target 路径或网址' }
            } else if (/^https?:\/\//i.test(target)) {
              await window.toolbox.app.openExternal(target)
              outObj = { ok: true, openedUrl: target }
            } else if (args.revealInFolder) {
              await window.toolbox.app.showInFolder(target)
              outObj = { ok: true, revealedPath: target }
            } else {
              const errMsg = await window.toolbox.app.openPath(target)
              outObj = errMsg ? { ok: false, error: errMsg } : { ok: true, openedPath: target }
            }
          } else if (tc.name === 'agent_copy_text') {
            const text = String(args.text ?? '')
            await window.toolbox.app.copyText(text)
            outObj = { ok: true, copiedLength: text.length }
          } else if (tc.name === 'agent_browser_list_tabs') {
            const profileId =
              typeof args.profileId === 'string' && args.profileId.trim()
                ? args.profileId.trim()
                : 'default'
            const [snap, tabsRes] = await Promise.all([
              window.toolbox.browser.getSnapshot(),
              window.toolbox.browser.listTabs(profileId)
            ])
            outObj = {
              ok: tabsRes.ok,
              executableAvailable: Boolean(snap.executablePath),
              profileId,
              profiles: snap.profiles.map((p) => ({
                id: p.id,
                name: p.name,
                running: p.running,
                headless: p.headless,
                tabsCount: p.tabsCount ?? 0
              })),
              tabs: tabsRes.tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })),
              error: tabsRes.error
            }
          } else if (tc.name === 'agent_browser_read_page') {
            const profileId =
              typeof args.profileId === 'string' && args.profileId.trim()
                ? args.profileId.trim()
                : 'default'
            const resRead = await window.toolbox.browser.readText(profileId, {
              url: typeof args.url === 'string' ? args.url : undefined,
              tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
              selector: typeof args.selector === 'string' ? args.selector : undefined,
              maxLength: typeof args.maxLength === 'number' ? args.maxLength : 6000
            })
            outObj = resRead as unknown as Record<string, unknown>
          } else {
            outObj = { ok: false, error: `未知内置工具: ${tc.name}` }
          }
        } catch (err) {
          outObj = { ok: false, error: err instanceof Error ? err.message : String(err) }
        }

        const rawJson = JSON.stringify(outObj)
        const clipped =
          rawJson.length > MAX_TOOL_RESULT_CHARS
            ? `${rawJson.slice(0, MAX_TOOL_RESULT_CHARS)}...(truncated)`
            : rawJson
        stepRec.durationMs = Date.now() - callStart
        stepRec.status = outObj.ok ? 'ok' : 'error'
        stepRec.resultSummary = summarizeResult(clipped)
        stepRec.resultRaw = clipped
        emitSteps()
        memoryEntries.push(`${tc.name}(${summarizeArgs(args)})=>${stepRec.status}`)

        toolResultMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: clipped
        })
        continue
      }

      // ToolBox Internal MCP Plugin Tool
      const toolInfo = mcpByName.get(tc.name)
      const friendly = toolInfo ? `${toolInfo.pluginName} · ${toolInfo.title}` : tc.name
      const stepRec: AgentStepRecord = {
        id: `mcp_${Date.now()}_${steps.length}`,
        stepIndex: steps.length + 1,
        kind: 'mcp',
        toolName: tc.name,
        label: friendly,
        status: 'running',
        argsSummary: summarizeArgs(args),
        argsRaw: args
      }
      steps.push(stepRec)
      callbacks.onStatusChange(
        toolInfo?.requireConfirmation
          ? `正在校验「${friendly}」参数...`
          : `正在调用「${friendly}」...`
      )
      emitSteps()

      if (!options.mcpEnabled) {
        stepRec.status = 'error'
        stepRec.durationMs = Date.now() - callStart
        stepRec.resultSummary = '宠物内部 MCP 开关已关闭'
        emitSteps()
        toolResultMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: JSON.stringify({
            ok: false,
            error: '桌面宠物的内部 MCP 调用开关已关闭，请在「设置 → 桌面宠物」中开启。'
          })
        })
        continue
      }

      // Inline chat-bubble confirmation flow for tools declaring requireConfirmation
      let skipDialogConfirm = false
      if (
        toolInfo?.requireConfirmation &&
        args.previewOnly !== true &&
        args.dryRun !== true &&
        callbacks.onRequestConfirmation
      ) {
        const pre = await window.toolbox.pet.preflightMcpTool(tc.name, args)
        if (!pre.ok) {
          const errMsg = pre.error || '参数校验失败'
          stepRec.durationMs = Date.now() - callStart
          stepRec.status = 'error'
          stepRec.resultSummary = summarizeResult(errMsg)
          stepRec.resultRaw = errMsg
          badges.push(`⚠️ ${toolInfo.title} 失败`)
          emitSteps()
          toolResultMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              plugin: toolInfo.pluginName,
              tool: toolInfo.title,
              error: errMsg
            })
          })
          continue
        }
        if (pre.needsConfirmation && pre.summary) {
          callbacks.onStatusChange(`请在上方确认气泡中核对「${friendly}」参数...`)
          const confirmReq: PendingToolConfirmation = {
            id: `cfm_${Date.now()}_${steps.length}`,
            toolName: tc.name,
            label: friendly,
            summary: {
              title: pre.summary.title || `确认执行：${friendly}`,
              message: pre.summary.message || `请核对以下参数后点击确认执行：`,
              detail: pre.summary.detail || JSON.stringify(args, null, 2),
              confirmLabel: pre.summary.confirmLabel || '确认执行',
              cancelLabel: pre.summary.cancelLabel || '取消'
            },
            args
          }
          const approved = await new Promise<boolean>((resolve) => {
            if (options.signal.aborted) {
              resolve(false)
              return
            }
            let settled = false
            const done = (val: boolean) => {
              if (settled) return
              settled = true
              options.signal.removeEventListener('abort', onAbort)
              resolve(val)
            }
            const onAbort = () => done(false)
            options.signal.addEventListener('abort', onAbort, { once: true })
            callbacks.onRequestConfirmation!(confirmReq).then(done).catch(() => done(false))
          })

          if (!approved) {
            stepRec.durationMs = Date.now() - callStart
            stepRec.status = 'aborted'
            stepRec.resultSummary = '用户已取消执行'
            emitSteps()
            if (options.signal.aborted) break
            const cancelErr =
              '用户在对话确认气泡中取消了本次执行，操作未运行。请礼貌询问主人需要修改哪些参数或内容。'
            toolResultMessages.push({
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                cancelledByUser: true,
                plugin: toolInfo.pluginName,
                tool: toolInfo.title,
                error: cancelErr
              })
            })
            continue
          }
          skipDialogConfirm = true
          callbacks.onStatusChange(`已确认，正在执行「${friendly}」...`)
        }
      }

      const mcpRes = await window.toolbox.pet.callMcpTool(
        tc.name,
        args,
        skipDialogConfirm ? { skipDialogConfirm: true } : undefined
      )
      const pluginLabel = mcpRes.pluginName || toolInfo?.pluginName || 'MCP'
      const titleLabel = mcpRes.toolTitle || toolInfo?.title || tc.name
      const rawText = mcpRes.text || (mcpRes.ok ? '执行成功' : mcpRes.error || '执行失败')
      const clippedText =
        rawText.length > MAX_TOOL_RESULT_CHARS
          ? `${rawText.slice(0, MAX_TOOL_RESULT_CHARS)}\n...(已截断，共 ${rawText.length} 字符)`
          : rawText

      stepRec.durationMs = mcpRes.durationMs || Date.now() - callStart
      stepRec.status = mcpRes.ok ? 'ok' : 'error'
      stepRec.resultSummary = summarizeResult(clippedText)
      stepRec.resultRaw = clippedText
      emitSteps()

      if (mcpRes.ok) {
        badges.push(`🔧 ${pluginLabel}: ${titleLabel}`)
        deliveredSources.push(clippedText)
        if (looksLikePendingAsyncResult(clippedText)) {
          sawPendingThisRound = true
        }
        repeatErrorCount = 0
        lastErrorSig = ''
      } else {
        badges.push(`⚠️ ${titleLabel} 失败`)
        const sig = `${tc.name}:${JSON.stringify(args)}`
        if (sig === lastErrorSig) {
          repeatErrorCount++
        } else {
          lastErrorSig = sig
          repeatErrorCount = 1
        }
      }

      memoryEntries.push(
        `${tc.name}(${summarizeArgs(args)})=>${mcpRes.ok ? summarizeResult(clippedText).slice(0, 80) : 'ERR:' + (mcpRes.error || '').slice(0, 50)}`
      )

      const toolPayload: Record<string, unknown> = {
        ok: mcpRes.ok,
        plugin: pluginLabel,
        tool: titleLabel,
        durationMs: mcpRes.durationMs,
        result: clippedText,
        error: mcpRes.error
      }
      if (sawPendingThisRound) {
        toolPayload._harnessHint =
          '该任务仍在进行中，请直接调用 agent_wait 等待适当秒数后继续查询，不要提前结束回复。'
      } else if (repeatErrorCount >= 3) {
        toolPayload._harnessHint =
          '该相同调用已连续失败 3 次，请停止重复尝试并调整参数或如实向用户说明原因。'
      }

      toolResultMessages.push({
        role: 'tool',
        toolCallId: tc.id,
        name: tc.name,
        content: JSON.stringify(toolPayload)
      })
    }

    if (options.signal.aborted) {
      return {
        ok: true,
        aborted: true,
        reply: '已按你的指令中止当前任务执行。',
        steps,
        badges: Array.from(new Set(badges)),
        appliedAnim,
        appliedPetExpr,
        artifacts: resolveFinalArtifacts(sanitizeAgentReply(reply)),
        memorySummary:
          memoryEntries.length > 0 ? memoryEntries.slice(-8).join(' | ') : undefined,
        totalDurationMs: Date.now() - runStart
      }
    }

    if (sawNonWaitActionThisRound) {
      lastNonWaitToolPending = sawPendingThisRound
    }

    convo = [
      ...convo,
      {
        role: 'assistant',
        content: reactionFabricated ? '' : res.content || '',
        toolCalls: roundCalls
      },
      ...toolResultMessages,
      ...(reactionFabricated
        ? [
            {
              role: 'user' as const,
              content:
                '[Agent Harness 强制拦截] 你刚才只调用了表情工具，尚未调用任何真实业务工具却虚构了结果！请立即真实调用对应 MCP/内置工具完成主人的请求。'
            }
          ]
        : [])
    ]

    // Final safety summary call if we reached maxSteps without final text
    if (step === maxSteps - 1 && !reply) {
      callbacks.onStatusChange('正在汇总执行结果...')
      const finalRes = await window.toolbox.ai.chat({
        profileId: options.profileId || undefined,
        temperature: options.temperature,
        messages: [
          ...convo,
          {
            role: 'user',
            content: '[Agent Harness] 已达到单轮最大步骤上限，请汇总目前已完成的结果与后续建议。'
          }
        ]
      })
      lastResOk = finalRes.ok
      lastError = finalRes.error
      if (finalRes.ok && finalRes.content) {
        reply = finalRes.content.trim()
      }
    }
  }

  callbacks.onStatusChange(null)
  const cleanReply = sanitizeAgentReply(reply)

  return {
    ok: lastResOk,
    reply: cleanReply,
    error: lastError,
    steps,
    badges: Array.from(new Set(badges)),
    appliedAnim,
    appliedPetExpr,
    artifacts: resolveFinalArtifacts(cleanReply),
    memorySummary:
      memoryEntries.length > 0 ? memoryEntries.slice(-10).join(' | ') : undefined,
    totalDurationMs: Date.now() - runStart
  }
}
