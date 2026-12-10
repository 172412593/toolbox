import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  clearPetChatHistoryFile,
  loadPetChatHistoryFromFile,
  MAX_PERSISTED_PET_MESSAGES,
  sanitizePetChatHistory,
  savePetChatHistoryToFile
} from '../src/main/services/pet-chat-store.ts'

describe('pet-chat-store', () => {
  it('sanitizePetChatHistory filters invalid entries and enforces message limit', () => {
    const raw = [
      null,
      { id: 'bad', role: 'system', content: 'skip' },
      { id: 'empty', role: 'assistant', content: '   ' },
      ...Array.from({ length: MAX_PERSISTED_PET_MESSAGES + 10 }, (_, idx) => ({
        id: `m_${idx}`,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        content: `msg ${idx}`
      }))
    ]
    const cleaned = sanitizePetChatHistory(raw)
    assert.equal(cleaned.length, MAX_PERSISTED_PET_MESSAGES)
    assert.equal(cleaned[0].id, 'm_10')
    assert.equal(cleaned[cleaned.length - 1].id, `m_${MAX_PERSISTED_PET_MESSAGES + 9}`)
  })

  it('saves atomically, loads cleanly, handles corruption, and clears file', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-pet-hist-'))
    const filePath = path.join(tmpDir, 'pet-chat-history.json')
    try {
      assert.deepEqual(loadPetChatHistoryFromFile(filePath), [])

      const savedOk = savePetChatHistoryToFile(filePath, [
        { id: 'u1', role: 'user', content: '你好曼波', attachedLabel: '📎 demo.txt' },
        {
          id: 'a1',
          role: 'assistant',
          content: '主人好呀~',
          reactionBadge: '😊 开心',
          totalDurationMs: 420,
          artifacts: [{ kind: 'url', value: 'https://example.com', label: 'example.com' }],
          steps: [
            {
              id: 's1',
              stepIndex: 1,
              kind: 'builtin',
              toolName: 'agent_copy_text',
              label: '复制文本',
              status: 'ok',
              durationMs: 12
            }
          ]
        }
      ])
      assert.equal(savedOk, true)

      const loaded = loadPetChatHistoryFromFile(filePath)
      assert.equal(loaded.length, 2)
      assert.equal(loaded[0].attachedLabel, '📎 demo.txt')
      assert.equal(loaded[1].steps?.[0].toolName, 'agent_copy_text')
      assert.equal(loaded[1].artifacts?.[0].value, 'https://example.com')

      // Corrupted JSON falls back cleanly
      writeFileSync(filePath, '{corrupted', 'utf-8')
      assert.deepEqual(loadPetChatHistoryFromFile(filePath), [])

      assert.equal(clearPetChatHistoryFile(filePath), true)
      assert.deepEqual(loadPetChatHistoryFromFile(filePath), [])
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
