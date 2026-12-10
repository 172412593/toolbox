import type { AiChatResponse, AiChatStreamEvent, AiToolCall } from '@shared/types'

export type ProviderChatOut = {
  content: string
  reasoning?: string
  toolCalls?: AiToolCall[]
  usage?: AiChatResponse['usage']
}

export type StreamEmitFn = (event: Omit<AiChatStreamEvent, 'streamId'>) => void

export function safeParseToolArgs(raw: unknown): {
  args: Record<string, unknown>
  rawText: string
} {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    return { args: obj, rawText: JSON.stringify(obj) }
  }
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { args: {}, rawText: '{}' }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, rawText: text }
    }
  } catch {
    // Ignore malformed JSON from model
  }
  return { args: {}, rawText: text }
}

export interface SseFrame {
  event: string
  data: string
}

/**
 * Incrementally parses Server-Sent Events (SSE) frames from a Web ReadableStream.
 * Handles CRLF/LF endings, multi-line data blocks, comments, and chunk boundaries.
 */
export async function readSseFrames(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: SseFrame) => void
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let currentEvent = ''
  let dataLines: string[] = []

  const flushFrame = (): void => {
    if (dataLines.length === 0) {
      currentEvent = ''
      return
    }
    const data = dataLines.join('\n')
    const event = currentEvent || 'message'
    currentEvent = ''
    dataLines = []
    onFrame({ event, data })
  }

  const processLine = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') {
      flushFrame()
      return
    }
    if (line.startsWith(':')) return
    const colonIdx = line.indexOf(':')
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    if (field === 'event') {
      currentEvent = value
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nlIdx = buffer.indexOf('\n')
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx)
        buffer = buffer.slice(nlIdx + 1)
        processLine(line)
        nlIdx = buffer.indexOf('\n')
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) {
      for (const line of buffer.split('\n')) {
        processLine(line)
      }
    }
    flushFrame()
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Ignore already-released reader
    }
  }
}

export function parseOpenAiJsonResponse(raw: string): ProviderChatOut {
  const data = JSON.parse(raw) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null
        reasoning_content?: string
        tool_calls?: Array<{
          id?: string
          function?: { name?: string; arguments?: string | Record<string, unknown> }
        }>
      }
    }>
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const msg = data.choices?.[0]?.message
  let content = ''
  if (typeof msg?.content === 'string') {
    content = msg.content
  } else if (Array.isArray(msg?.content)) {
    content = msg.content.map((c) => c.text || '').join('')
  } else if (typeof msg?.reasoning_content === 'string' && !(msg.tool_calls?.length)) {
    content = msg.reasoning_content
  }

  const toolCalls: AiToolCall[] = []
  if (Array.isArray(msg?.tool_calls)) {
    for (let i = 0; i < msg.tool_calls.length; i++) {
      const tc = msg.tool_calls[i]
      const name = String(tc?.function?.name || '').trim()
      if (!name) continue
      const parsed = safeParseToolArgs(tc?.function?.arguments)
      toolCalls.push({
        id: String(tc?.id || `call_${Date.now()}_${i}`),
        name,
        arguments: parsed.args,
        rawArguments: parsed.rawText
      })
    }
  }

  return {
    content,
    reasoning: typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          completionTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens
        }
      : undefined
  }
}

export async function consumeOpenAiSseStream(
  body: ReadableStream<Uint8Array>,
  emit?: StreamEmitFn
): Promise<ProviderChatOut> {
  let content = ''
  let reasoning = ''
  let usage: AiChatResponse['usage']
  const toolAcc = new Map<number, { id: string; name: string; rawArgs: string; notified: boolean }>()

  await readSseFrames(body, ({ data }) => {
    const trimmed = data.trim()
    if (!trimmed || trimmed === '[DONE]') return
    let parsed: {
      choices?: Array<{
        delta?: {
          content?: string | Array<{ type?: string; text?: string }> | null
          reasoning_content?: string | null
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
    }
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return
    }

    if (parsed.usage) {
      usage = {
        promptTokens: parsed.usage.prompt_tokens,
        completionTokens: parsed.usage.completion_tokens,
        totalTokens: parsed.usage.total_tokens
      }
    }

    const delta = parsed.choices?.[0]?.delta
    if (!delta) return

    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      reasoning += delta.reasoning_content
      emit?.({ kind: 'reasoning', delta: delta.reasoning_content })
    }

    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content
      emit?.({ kind: 'delta', delta: delta.content })
    } else if (Array.isArray(delta.content)) {
      const piece = delta.content.map((c) => c.text || '').join('')
      if (piece) {
        content += piece
        emit?.({ kind: 'delta', delta: piece })
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (let i = 0; i < delta.tool_calls.length; i++) {
        const tc = delta.tool_calls[i]
        const idx = typeof tc.index === 'number' ? tc.index : i
        const cur = toolAcc.get(idx) ?? { id: '', name: '', rawArgs: '', notified: false }
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) {
          cur.name += tc.function.name
          if (!cur.notified && cur.name.trim()) {
            cur.notified = true
            emit?.({ kind: 'tool_call_start', toolName: cur.name.trim() })
          }
        }
        if (typeof tc.function?.arguments === 'string') {
          cur.rawArgs += tc.function.arguments
        }
        toolAcc.set(idx, cur)
      }
    }
  })

  const toolCalls: AiToolCall[] = []
  const sortedIndices = Array.from(toolAcc.keys()).sort((a, b) => a - b)
  for (const idx of sortedIndices) {
    const entry = toolAcc.get(idx)!
    const name = entry.name.trim()
    if (!name) continue
    const parsedArgs = safeParseToolArgs(entry.rawArgs)
    toolCalls.push({
      id: entry.id || `call_${Date.now()}_${idx}`,
      name,
      arguments: parsedArgs.args,
      rawArguments: parsedArgs.rawText
    })
  }

  if (!content && reasoning && toolCalls.length === 0) {
    content = reasoning
  }

  return {
    content,
    reasoning: reasoning || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage
  }
}

export function parseAnthropicJsonResponse(raw: string): ProviderChatOut {
  const data = JSON.parse(raw) as {
    content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>
    usage?: { input_tokens?: number; output_tokens?: number }
  }
  const content = (data.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')

  const toolCalls: AiToolCall[] = []
  for (let i = 0; i < (data.content ?? []).length; i++) {
    const b = data.content![i]
    if (b.type === 'tool_use' && b.name) {
      const parsed = safeParseToolArgs(b.input)
      toolCalls.push({
        id: String(b.id || `toolu_${Date.now()}_${i}`),
        name: b.name,
        arguments: parsed.args,
        rawArguments: parsed.rawText
      })
    }
  }

  return {
    content,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: data.usage
      ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
          totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0)
        }
      : undefined
  }
}

export async function consumeAnthropicSseStream(
  body: ReadableStream<Uint8Array>,
  emit?: StreamEmitFn
): Promise<ProviderChatOut> {
  let content = ''
  let reasoning = ''
  let inputTokens: number | undefined
  let outputTokens: number | undefined
  const toolBlocks = new Map<number, { id: string; name: string; partialJson: string; initialInput?: unknown }>()

  await readSseFrames(body, ({ data }) => {
    const trimmed = data.trim()
    if (!trimmed) return
    let evt: {
      type?: string
      index?: number
      message?: { usage?: { input_tokens?: number; output_tokens?: number } }
      content_block?: { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }
      delta?: { type?: string; text?: string; thinking?: string; partial_json?: string }
      usage?: { input_tokens?: number; output_tokens?: number }
    }
    try {
      evt = JSON.parse(trimmed)
    } catch {
      return
    }

    if (evt.type === 'message_start') {
      if (evt.message?.usage?.input_tokens !== undefined) {
        inputTokens = evt.message.usage.input_tokens
      }
      if (evt.message?.usage?.output_tokens !== undefined) {
        outputTokens = evt.message.usage.output_tokens
      }
      return
    }

    if (evt.type === 'content_block_start' && evt.content_block) {
      const idx = evt.index ?? toolBlocks.size
      if (evt.content_block.type === 'tool_use' && evt.content_block.name) {
        const name = evt.content_block.name
        toolBlocks.set(idx, {
          id: evt.content_block.id || `toolu_${Date.now()}_${idx}`,
          name,
          partialJson: '',
          initialInput:
            evt.content_block.input &&
            typeof evt.content_block.input === 'object' &&
            Object.keys(evt.content_block.input as Record<string, unknown>).length > 0
              ? evt.content_block.input
              : undefined
        })
        emit?.({ kind: 'tool_call_start', toolName: name })
      } else if (evt.content_block.type === 'text' && evt.content_block.text) {
        content += evt.content_block.text
        emit?.({ kind: 'delta', delta: evt.content_block.text })
      } else if (evt.content_block.type === 'thinking' && evt.content_block.thinking) {
        reasoning += evt.content_block.thinking
        emit?.({ kind: 'reasoning', delta: evt.content_block.thinking })
      }
      return
    }

    if (evt.type === 'content_block_delta' && evt.delta) {
      if (evt.delta.type === 'text_delta' && typeof evt.delta.text === 'string' && evt.delta.text) {
        content += evt.delta.text
        emit?.({ kind: 'delta', delta: evt.delta.text })
      } else if (
        evt.delta.type === 'thinking_delta' &&
        typeof evt.delta.thinking === 'string' &&
        evt.delta.thinking
      ) {
        reasoning += evt.delta.thinking
        emit?.({ kind: 'reasoning', delta: evt.delta.thinking })
      } else if (
        evt.delta.type === 'input_json_delta' &&
        typeof evt.delta.partial_json === 'string' &&
        evt.index !== undefined
      ) {
        const blk = toolBlocks.get(evt.index)
        if (blk) blk.partialJson += evt.delta.partial_json
      }
      return
    }

    if (evt.type === 'message_delta' && evt.usage) {
      if (evt.usage.output_tokens !== undefined) outputTokens = evt.usage.output_tokens
      if (evt.usage.input_tokens !== undefined) inputTokens = evt.usage.input_tokens
    }
  })

  const toolCalls: AiToolCall[] = []
  for (const idx of Array.from(toolBlocks.keys()).sort((a, b) => a - b)) {
    const blk = toolBlocks.get(idx)!
    const parsed = blk.partialJson.trim()
      ? safeParseToolArgs(blk.partialJson)
      : safeParseToolArgs(blk.initialInput ?? {})
    toolCalls.push({
      id: blk.id,
      name: blk.name,
      arguments: parsed.args,
      rawArguments: parsed.rawText
    })
  }

  return {
    content,
    reasoning: reasoning || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage:
      inputTokens !== undefined || outputTokens !== undefined
        ? {
            promptTokens: inputTokens,
            completionTokens: outputTokens,
            totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0)
          }
        : undefined
  }
}

interface GeminiPayloadChunk {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string
        thought?: boolean
        functionCall?: { name?: string; args?: Record<string, unknown> }
      }>
    }
  }>
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  }
}

export function parseGeminiJsonResponse(raw: string): ProviderChatOut {
  const parsed = JSON.parse(raw) as GeminiPayloadChunk | GeminiPayloadChunk[]
  const chunks = Array.isArray(parsed) ? parsed : [parsed]
  let content = ''
  let reasoning = ''
  const toolCalls: AiToolCall[] = []
  let usage: AiChatResponse['usage']

  for (const data of chunks) {
    const respParts = data.candidates?.[0]?.content?.parts ?? []
    for (const part of respParts) {
      if (part.thought && typeof part.text === 'string') {
        reasoning += part.text
      } else if (typeof part.text === 'string' && part.text) {
        content += part.text
      }
      if (part.functionCall?.name) {
        const args = safeParseToolArgs(part.functionCall.args)
        toolCalls.push({
          id: `gem_call_${Date.now()}_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: args.args,
          rawArguments: args.rawText
        })
      }
    }
    if (data.usageMetadata) {
      usage = {
        promptTokens: data.usageMetadata.promptTokenCount,
        completionTokens: data.usageMetadata.candidatesTokenCount,
        totalTokens: data.usageMetadata.totalTokenCount
      }
    }
  }

  return {
    content,
    reasoning: reasoning || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage
  }
}

export async function consumeGeminiSseStream(
  body: ReadableStream<Uint8Array>,
  emit?: StreamEmitFn
): Promise<ProviderChatOut> {
  let content = ''
  let reasoning = ''
  const toolCalls: AiToolCall[] = []
  let usage: AiChatResponse['usage']

  await readSseFrames(body, ({ data }) => {
    const trimmed = data.trim()
    if (!trimmed || trimmed === '[DONE]') return
    let chunk: GeminiPayloadChunk
    try {
      chunk = JSON.parse(trimmed)
    } catch {
      return
    }

    const parts = chunk.candidates?.[0]?.content?.parts ?? []
    for (const part of parts) {
      if (part.thought && typeof part.text === 'string' && part.text) {
        reasoning += part.text
        emit?.({ kind: 'reasoning', delta: part.text })
      } else if (typeof part.text === 'string' && part.text) {
        content += part.text
        emit?.({ kind: 'delta', delta: part.text })
      }
      if (part.functionCall?.name) {
        const parsedArgs = safeParseToolArgs(part.functionCall.args)
        emit?.({ kind: 'tool_call_start', toolName: part.functionCall.name })
        toolCalls.push({
          id: `gem_call_${Date.now()}_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: parsedArgs.args,
          rawArguments: parsedArgs.rawText
        })
      }
    }

    if (chunk.usageMetadata) {
      usage = {
        promptTokens: chunk.usageMetadata.promptTokenCount,
        completionTokens: chunk.usageMetadata.candidatesTokenCount,
        totalTokens: chunk.usageMetadata.totalTokenCount
      }
    }
  })

  return {
    content,
    reasoning: reasoning || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage
  }
}
