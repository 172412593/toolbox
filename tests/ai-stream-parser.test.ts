import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  consumeAnthropicSseStream,
  consumeGeminiSseStream,
  consumeOpenAiSseStream,
  parseAnthropicJsonResponse,
  parseGeminiJsonResponse,
  parseOpenAiJsonResponse,
  readSseFrames,
  safeParseToolArgs
} from '../src/main/services/ai-stream-parser.ts'

function streamFromChunks(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(typeof c === 'string' ? encoder.encode(c) : c)
      }
      controller.close()
    }
  })
}

describe('ai-stream-parser', () => {
  it('safeParseToolArgs handles objects, JSON strings, and malformed strings', () => {
    assert.deepEqual(safeParseToolArgs({ a: 1 }).args, { a: 1 })
    assert.deepEqual(safeParseToolArgs('{"city":"Shanghai"}').args, { city: 'Shanghai' })
    assert.deepEqual(safeParseToolArgs('{bad json').args, {})
    assert.equal(safeParseToolArgs('{bad json').rawText, '{bad json')
  })

  it('readSseFrames handles split UTF-8 bytes, CRLF, comments, and multi-line data', async () => {
    const fullBytes = new TextEncoder().encode(
      ': keep-alive\r\nevent: delta\r\ndata: 你好\r\ndata: 曼波\r\n\r\ndata: [DONE]\n\n'
    )
    // Split right through the middle of a multi-byte Chinese UTF-8 character
    const splitAt = fullBytes.indexOf(0xe4) + 1
    const frames: Array<{ event: string; data: string }> = []
    await readSseFrames(
      streamFromChunks([fullBytes.slice(0, splitAt), fullBytes.slice(splitAt)]),
      (f) => frames.push(f)
    )
    assert.equal(frames.length, 2)
    assert.deepEqual(frames[0], { event: 'delta', data: '你好\n曼波' })
    assert.deepEqual(frames[1], { event: 'message', data: '[DONE]' })
  })

  it('consumeOpenAiSseStream assembles deltas, reasoning, split tool calls, and usage', async () => {
    const events: Array<{ kind: string; delta?: string; toolName?: string }> = []
    const stream = streamFromChunks([
      'data: {"choices":[{"delta":{"reasoning_content":"先查一下"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"好的，"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"马上处理"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"list_todos","arguments":"{\\"sta"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"tus\\":\\"open\\"}"}}]}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}\n\n',
      'data: [DONE]\n\n'
    ])

    const out = await consumeOpenAiSseStream(stream, (e) => events.push(e))
    assert.equal(out.content, '好的，马上处理')
    assert.equal(out.reasoning, '先查一下')
    assert.deepEqual(out.usage, { promptTokens: 12, completionTokens: 8, totalTokens: 20 })
    assert.equal(out.toolCalls?.length, 1)
    assert.equal(out.toolCalls?.[0].id, 'call_1')
    assert.equal(out.toolCalls?.[0].name, 'list_todos')
    assert.deepEqual(out.toolCalls?.[0].arguments, { status: 'open' })
    assert.deepEqual(
      events.map((e) => e.kind),
      ['reasoning', 'delta', 'delta', 'tool_call_start']
    )
  })

  it('consumeAnthropicSseStream assembles thinking, text, tool_use partial JSON, and usage', async () => {
    const events: Array<{ kind: string; delta?: string; toolName?: string }> = []
    const stream = streamFromChunks([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":30}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"分析步骤"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"完成啦！"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_9","name":"agent_copy_text","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"text\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"hi\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":15}}\n\n'
    ])

    const out = await consumeAnthropicSseStream(stream, (e) => events.push(e))
    assert.equal(out.content, '完成啦！')
    assert.equal(out.reasoning, '分析步骤')
    assert.deepEqual(out.usage, { promptTokens: 30, completionTokens: 15, totalTokens: 45 })
    assert.equal(out.toolCalls?.length, 1)
    assert.equal(out.toolCalls?.[0].name, 'agent_copy_text')
    assert.deepEqual(out.toolCalls?.[0].arguments, { text: 'hi' })
    assert.ok(events.some((e) => e.kind === 'tool_call_start' && e.toolName === 'agent_copy_text'))
  })

  it('consumeGeminiSseStream assembles thought parts, text deltas, function calls, and usage', async () => {
    const events: Array<{ kind: string; delta?: string; toolName?: string }> = []
    const stream = streamFromChunks([
      'data: {"candidates":[{"content":{"parts":[{"text":"思考中","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"你好世界"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"scan_week","args":{"days":7}}}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"totalTokenCount":15}}\n\n'
    ])

    const out = await consumeGeminiSseStream(stream, (e) => events.push(e))
    assert.equal(out.content, '你好世界')
    assert.equal(out.reasoning, '思考中')
    assert.equal(out.toolCalls?.length, 1)
    assert.equal(out.toolCalls?.[0].name, 'scan_week')
    assert.deepEqual(out.toolCalls?.[0].arguments, { days: 7 })
    assert.deepEqual(out.usage, { promptTokens: 10, completionTokens: 5, totalTokens: 15 })
    assert.deepEqual(
      events.map((e) => e.kind),
      ['reasoning', 'delta', 'tool_call_start']
    )
  })

  it('non-streaming JSON parsers handle all 3 provider formats', () => {
    const oa = parseOpenAiJsonResponse(
      JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 3 } })
    )
    assert.equal(oa.content, 'ok')
    assert.equal(oa.usage?.totalTokens, 3)

    const ant = parseAnthropicJsonResponse(
      JSON.stringify({
        content: [{ type: 'text', text: 'hello' }],
        usage: { input_tokens: 2, output_tokens: 4 }
      })
    )
    assert.equal(ant.content, 'hello')
    assert.equal(ant.usage?.totalTokens, 6)

    const gem = parseGeminiJsonResponse(
      JSON.stringify([
        { candidates: [{ content: { parts: [{ text: 'part1-' }] } }] },
        { candidates: [{ content: { parts: [{ text: 'part2' }] } }] }
      ])
    )
    assert.equal(gem.content, 'part1-part2')
  })
})
