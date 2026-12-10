import crypto from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STORE_DIR = process.env.TB_QUICK_VAULT_DIR
  ? path.resolve(process.env.TB_QUICK_VAULT_DIR)
  : path.join(os.homedir(), '.toolbox-quick-vault')
const STORE_FILE = path.join(STORE_DIR, 'vault.json')
const BACKUP_FILE = path.join(STORE_DIR, 'vault.backup.json')

const DEFAULT_CATEGORIES = [
  { id: 'cat_account', name: '账号凭据', color: '#f59e0b' },
  { id: 'cat_config', name: '环境配置', color: '#3b82f6' },
  { id: 'cat_snippet', name: '常用文本', color: '#10b981' },
  { id: 'cat_ops', name: '开发运维', color: '#8b5cf6' }
]

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`
}

function nowIso() {
  return new Date().toISOString()
}

function createSeedStore() {
  const now = nowIso()
  return {
    version: 1,
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    items: [
      {
        id: 'vlt_demo_cred',
        type: 'credential',
        title: '示例 · 内网管理后台账号',
        categoryId: 'cat_account',
        tags: ['示例', '后台', '测试环境'],
        pinned: true,
        note: '这是示例账号密码卡片：可点击卡片或详情中的复制按钮一键复制账号/密码，也可以直接编辑或删除。',
        credential: {
          username: 'admin@example.local',
          password: 'Demo#Pass2026!ChangeMe',
          url: 'http://127.0.0.1:8080/admin',
          extra: 'MFA 备用恢复口令：DEMO-8848'
        },
        snippet: { content: '', format: 'text' },
        blocks: [],
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'vlt_demo_kv',
        type: 'kv',
        title: '示例 · 项目核心服务配置（多块表格）',
        categoryId: 'cat_config',
        tags: ['示例', 'Redis', 'MySQL', '配置'],
        pinned: true,
        note: '支持多个独立的 Key-Value 配置块，点击任意 Value 一键复制，敏感行自动遮罩，支持一键导出 .env / JSON / YAML。',
        credential: { username: '', password: '', url: '', extra: '' },
        snippet: { content: '', format: 'text' },
        blocks: [
          {
            id: 'blk_demo_1',
            title: '测试环境 · 数据库与缓存',
            rows: [
              { id: 'row_demo_1', key: 'DB_HOST', value: '10.0.10.24', note: '内网测试库', secret: false },
              { id: 'row_demo_2', key: 'DB_PORT', value: '3306', note: 'MySQL 8.0', secret: false },
              { id: 'row_demo_3', key: 'DB_USER', value: 'dev_readonly', note: '只读账号', secret: false },
              { id: 'row_demo_4', key: 'DB_PASSWORD', value: 'TestDB_Secret_9981', note: '开启脱敏隐藏', secret: true },
              { id: 'row_demo_5', key: 'REDIS_URL', value: 'redis://10.0.10.25:6379/2', note: '会话缓存库', secret: false }
            ]
          },
          {
            id: 'blk_demo_2',
            title: '对象存储与网关参数',
            rows: [
              { id: 'row_demo_6', key: 'OSS_BUCKET', value: 'team-assets-staging', note: '上海地域', secret: false },
              { id: 'row_demo_7', key: 'API_BASE_URL', value: 'https://staging-api.example.local/v1', note: '联调入口', secret: false },
              { id: 'row_demo_8', key: 'APP_SECRET_KEY', value: 'sk_staging_demo_a1b2c3d4e5', note: '签名密钥', secret: true }
            ]
          }
        ],
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'vlt_demo_snippet',
        type: 'snippet',
        title: '示例 · 常用排查命令与话术片段',
        categoryId: 'cat_snippet',
        tags: ['示例', '命令', '快捷文本'],
        pinned: false,
        note: '可存放常用 SQL、Shell 命令、开票信息、地址、回复模板等小段文本。',
        credential: { username: '', password: '', url: '', extra: '' },
        snippet: {
          content: '# 查看占用端口的进程 (Windows PowerShell)\nnetstat -ano | findstr :17890\n\n# 实时追踪最近 100 行日志\ntail -n 100 -f /var/log/app/service.log',
          format: 'shell'
        },
        blocks: [],
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now
      }
    ]
  }
}

function ensureDir() {
  mkdirSync(STORE_DIR, { recursive: true })
}

function normalizeTags(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，\s]+/)
      : []
  const seen = new Set()
  const out = []
  for (const item of arr) {
    const clean = String(item || '').trim().replace(/^#+/, '').slice(0, 28)
    if (!clean) continue
    const low = clean.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(clean)
    if (out.length >= 20) break
  }
  return out
}

function normalizeBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return []
  return rawBlocks
    .filter((b) => b && typeof b === 'object')
    .map((b, idx) => {
      const rows = Array.isArray(b.rows)
        ? b.rows
            .filter((r) => r && typeof r === 'object')
            .map((r) => ({
              id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : uid('row'),
              key: String(r.key ?? '').trim().slice(0, 160),
              value: String(r.value ?? ''),
              note: String(r.note ?? '').trim().slice(0, 240),
              secret: Boolean(r.secret)
            }))
            .filter((r) => r.key || r.value || r.note)
        : []
      return {
        id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : uid('blk'),
        title: String(b.title ?? '').trim().slice(0, 80) || `配置块 ${idx + 1}`,
        rows
      }
    })
}

function normalizeItem(raw, existing = null) {
  const validTypes = new Set(['credential', 'snippet', 'kv'])
  const type = validTypes.has(raw.type) ? raw.type : existing?.type || 'snippet'
  const title = String(raw.title ?? existing?.title ?? '').trim().slice(0, 120)
  if (!title) throw new Error('条目标题不能为空')

  const credRaw = raw.credential && typeof raw.credential === 'object' ? raw.credential : existing?.credential || {}
  const snipRaw = raw.snippet && typeof raw.snippet === 'object' ? raw.snippet : existing?.snippet || {}
  const now = nowIso()

  const blocks =
    raw.blocks !== undefined
      ? normalizeBlocks(raw.blocks)
      : Array.isArray(existing?.blocks)
        ? normalizeBlocks(existing.blocks)
        : []

  return {
    id: existing?.id || (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('vlt')),
    type,
    title,
    categoryId:
      raw.categoryId !== undefined
        ? raw.categoryId
          ? String(raw.categoryId).trim()
          : null
        : existing?.categoryId ?? null,
    tags: raw.tags !== undefined ? normalizeTags(raw.tags) : existing?.tags || [],
    pinned: typeof raw.pinned === 'boolean' ? raw.pinned : Boolean(existing?.pinned),
    note: String(raw.note ?? existing?.note ?? '').slice(0, 4000),
    credential: {
      username: String(credRaw.username ?? '').slice(0, 300),
      password: String(credRaw.password ?? '').slice(0, 500),
      url: String(credRaw.url ?? '').slice(0, 1000),
      extra: String(credRaw.extra ?? '').slice(0, 2000)
    },
    snippet: {
      content: String(snipRaw.content ?? raw.text ?? '').slice(0, 100000),
      format: String(snipRaw.format ?? raw.language ?? 'text').trim().slice(0, 24) || 'text'
    },
    blocks,
    useCount: Number(existing?.useCount ?? raw.useCount ?? 0) || 0,
    lastUsedAt: existing?.lastUsedAt ?? raw.lastUsedAt ?? null,
    createdAt: existing?.createdAt || raw.createdAt || now,
    updatedAt: now
  }
}

function loadStore() {
  ensureDir()
  if (!existsSync(STORE_FILE)) {
    const seed = createSeedStore()
    saveStore(seed)
    return seed
  }
  try {
    const parsed = JSON.parse(readFileSync(STORE_FILE, 'utf-8'))
    const categories = Array.isArray(parsed.categories) ? parsed.categories : DEFAULT_CATEGORIES.map((c) => ({ ...c }))
    const items = Array.isArray(parsed.items) ? parsed.items : []
    return { version: 1, categories, items }
  } catch {
    if (existsSync(BACKUP_FILE)) {
      try {
        const bak = JSON.parse(readFileSync(BACKUP_FILE, 'utf-8'))
        if (bak && Array.isArray(bak.items)) {
          return {
            version: 1,
            categories: Array.isArray(bak.categories) ? bak.categories : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
            items: bak.items
          }
        }
      } catch {
        // fallback below
      }
    }
    return { version: 1, categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })), items: [] }
  }
}

function saveStore(store) {
  ensureDir()
  if (existsSync(STORE_FILE)) {
    try {
      copyFileSync(STORE_FILE, BACKUP_FILE)
    } catch {
      // ignore backup failure
    }
  }
  const tmpFile = `${STORE_FILE}.${process.pid}.tmp`
  writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8')
  renameSync(tmpFile, STORE_FILE)
}

function buildTagStats(items) {
  const map = new Map()
  for (const item of items) {
    for (const tag of item.tags || []) {
      const key = tag.toLowerCase()
      const prev = map.get(key)
      if (prev) {
        prev.count += 1
      } else {
        map.set(key, { name: tag, count: 1 })
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

function buildResponse(store, extra = {}) {
  const counts = { all: store.items.length, credential: 0, snippet: 0, kv: 0, pinned: 0, blocks: 0 }
  for (const item of store.items) {
    if (item.type === 'credential') counts.credential += 1
    else if (item.type === 'snippet') counts.snippet += 1
    else if (item.type === 'kv') counts.kv += 1
    if (item.pinned) counts.pinned += 1
    counts.blocks += Array.isArray(item.blocks) ? item.blocks.length : 0
  }
  return {
    ok: true,
    storeFile: STORE_FILE,
    categories: store.categories,
    items: store.items,
    tags: buildTagStats(store.items),
    stats: counts,
    ...extra
  }
}

function maskItemForMcp(item) {
  const copy = {
    id: item.id,
    type: item.type,
    title: item.title,
    categoryId: item.categoryId,
    tags: item.tags || [],
    pinned: Boolean(item.pinned),
    note: item.note || '',
    updatedAt: item.updatedAt
  }
  if (item.type === 'credential') {
    copy.credential = {
      username: item.credential?.username || '',
      password: item.credential?.password ? '•••••••• (已脱敏)' : '',
      url: item.credential?.url || '',
      extra: item.credential?.extra ? '(存在附加字段，请在 ToolBox 界面查看)' : ''
    }
  }
  if (item.type === 'snippet') {
    copy.snippet = {
      format: item.snippet?.format || 'text',
      content: item.snippet?.content || ''
    }
  }
  if (Array.isArray(item.blocks) && item.blocks.length > 0) {
    copy.blocks = item.blocks.map((b) => ({
      title: b.title,
      rows: (b.rows || []).map((r) => ({
        key: r.key,
        value: r.secret ? '•••••••• (已脱敏)' : r.value,
        note: r.note || '',
        secret: Boolean(r.secret)
      }))
    }))
  }
  return copy
}

function itemMatchesQuery(item, q) {
  if (!q) return true
  const hay = [
    item.title,
    item.note,
    ...(item.tags || []),
    item.credential?.username,
    item.credential?.url,
    item.credential?.extra,
    item.snippet?.content,
    ...(item.blocks || []).flatMap((b) => [
      b.title,
      ...(b.rows || []).flatMap((r) => [r.key, r.secret ? '' : r.value, r.note])
    ])
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  return hay.includes(q)
}

function handleAction(payload) {
  const action = String(payload.action || 'list').trim()
  const store = loadStore()

  if (action === 'list') {
    return buildResponse(store)
  }

  if (action === 'upsert_item') {
    const raw = payload.item || payload
    const idx = raw.id ? store.items.findIndex((i) => i.id === raw.id) : -1
    const existing = idx !== -1 ? store.items[idx] : null
    const normalized = normalizeItem(raw, existing)
    if (idx !== -1) {
      store.items[idx] = normalized
    } else {
      store.items.unshift(normalized)
    }
    saveStore(store)
    return buildResponse(store, { item: normalized })
  }

  if (action === 'delete_item') {
    const id = String(payload.id || '').trim()
    const before = store.items.length
    store.items = store.items.filter((i) => i.id !== id)
    if (store.items.length !== before) saveStore(store)
    return buildResponse(store, { deletedId: id })
  }

  if (action === 'duplicate_item') {
    const id = String(payload.id || '').trim()
    const src = store.items.find((i) => i.id === id)
    if (!src) throw new Error('未找到要复制的条目')
    const now = nowIso()
    const cloned = {
      ...JSON.parse(JSON.stringify(src)),
      id: uid('vlt'),
      title: `${src.title} (副本)`,
      pinned: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
      blocks: (src.blocks || []).map((b) => ({
        ...b,
        id: uid('blk'),
        rows: (b.rows || []).map((r) => ({ ...r, id: uid('row') }))
      }))
    }
    store.items.unshift(cloned)
    saveStore(store)
    return buildResponse(store, { item: cloned })
  }

  if (action === 'toggle_pin') {
    const id = String(payload.id || '').trim()
    const item = store.items.find((i) => i.id === id)
    if (!item) throw new Error('条目不存在')
    item.pinned = !item.pinned
    item.updatedAt = nowIso()
    saveStore(store)
    return buildResponse(store, { item })
  }

  if (action === 'mark_used') {
    const id = String(payload.id || '').trim()
    const item = store.items.find((i) => i.id === id)
    if (item) {
      item.useCount = (Number(item.useCount) || 0) + 1
      item.lastUsedAt = nowIso()
      saveStore(store)
    }
    return buildResponse(store, { item: item || null })
  }

  if (action === 'upsert_category') {
    const raw = payload.category || payload
    const name = String(raw.name || '').trim().slice(0, 32)
    if (!name) throw new Error('分类名称不能为空')
    const color = /^#[0-9a-fA-F]{6}$/.test(String(raw.color || '')) ? String(raw.color) : '#3b82f6'
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ''
    const idx = id ? store.categories.findIndex((c) => c.id === id) : -1
    let cat
    if (idx !== -1) {
      store.categories[idx] = { ...store.categories[idx], name, color }
      cat = store.categories[idx]
    } else {
      cat = { id: uid('cat'), name, color }
      store.categories.push(cat)
    }
    saveStore(store)
    return buildResponse(store, { category: cat })
  }

  if (action === 'delete_category') {
    const id = String(payload.id || '').trim()
    store.categories = store.categories.filter((c) => c.id !== id)
    for (const item of store.items) {
      if (item.categoryId === id) item.categoryId = null
    }
    saveStore(store)
    return buildResponse(store, { deletedCategoryId: id })
  }

  if (action === 'export_json') {
    const maskSecrets = Boolean(payload.maskSecrets)
    const exportedItems = maskSecrets
      ? store.items.map((item) => ({
          ...item,
          credential: item.credential
            ? {
                ...item.credential,
                password: item.credential.password ? '' : '',
                extra: item.credential.extra ? '' : ''
              }
            : undefined,
          blocks: (item.blocks || []).map((b) => ({
            ...b,
            rows: (b.rows || []).map((r) => ({ ...r, value: r.secret ? '' : r.value }))
          }))
        }))
      : store.items
    return {
      ok: true,
      exportData: {
        schema: 'toolbox-quick-vault/v1',
        exportedAt: nowIso(),
        masked: maskSecrets,
        categories: store.categories,
        items: exportedItems
      }
    }
  }

  if (action === 'import_json') {
    const rawText = typeof payload.jsonText === 'string' ? payload.jsonText : ''
    const data = payload.data && typeof payload.data === 'object' ? payload.data : JSON.parse(rawText || '{}')
    if (!data || !Array.isArray(data.items)) {
      throw new Error('导入文件格式无效：缺少 items 数组')
    }

    const existingCatIds = new Set(store.categories.map((c) => c.id))
    let addedCats = 0
    if (Array.isArray(data.categories)) {
      for (const c of data.categories) {
        if (!c || typeof c !== 'object' || !c.name) continue
        const cid = String(c.id || '').trim() || uid('cat')
        if (!existingCatIds.has(cid)) {
          store.categories.push({
            id: cid,
            name: String(c.name).trim().slice(0, 32),
            color: /^#[0-9a-fA-F]{6}$/.test(String(c.color || '')) ? String(c.color) : '#3b82f6'
          })
          existingCatIds.add(cid)
          addedCats += 1
        }
      }
    }

    const existingIds = new Set(store.items.map((i) => i.id))
    let addedItems = 0
    let updatedItems = 0
    const mode = payload.mode === 'overwrite' ? 'overwrite' : 'merge'

    for (const rawItem of data.items) {
      if (!rawItem || typeof rawItem !== 'object' || !rawItem.title) continue
      const candidateId = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : ''
      if (candidateId && existingIds.has(candidateId)) {
        if (mode === 'overwrite') {
          const idx = store.items.findIndex((i) => i.id === candidateId)
          store.items[idx] = normalizeItem(rawItem, store.items[idx])
          updatedItems += 1
        } else {
          const cloned = normalizeItem({ ...rawItem, id: uid('vlt'), title: `${String(rawItem.title).trim()} (导入)` })
          store.items.unshift(cloned)
          existingIds.add(cloned.id)
          addedItems += 1
        }
      } else {
        const normalized = normalizeItem(rawItem)
        store.items.unshift(normalized)
        existingIds.add(normalized.id)
        addedItems += 1
      }
    }

    saveStore(store)
    return buildResponse(store, { addedCats, addedItems, updatedItems })
  }

  if (action === 'mcp_taxonomy') {
    return {
      ok: true,
      categories: store.categories,
      tags: buildTagStats(store.items),
      totalItems: store.items.length
    }
  }

  if (action === 'mcp_search') {
    const q = String(payload.query || '').trim().toLowerCase()
    const type = String(payload.type || 'all').trim()
    const catFilter = String(payload.category || '').trim().toLowerCase()
    const tagFilter = String(payload.tag || '').trim().toLowerCase()

    const catById = new Map(store.categories.map((c) => [c.id, c.name.toLowerCase()]))
    const matched = store.items
      .filter((item) => {
        if (type && type !== 'all' && item.type !== type) return false
        if (catFilter) {
          const cid = String(item.categoryId || '').toLowerCase()
          const cname = catById.get(item.categoryId) || ''
          if (cid !== catFilter && !cname.includes(catFilter)) return false
        }
        if (tagFilter && !(item.tags || []).some((t) => t.toLowerCase() === tagFilter)) return false
        return itemMatchesQuery(item, q)
      })
      .slice(0, 30)
      .map(maskItemForMcp)

    return {
      ok: true,
      total: matched.length,
      items: matched
    }
  }

  if (action === 'mcp_save_entry') {
    const normalized = normalizeItem({
      type: payload.type || 'snippet',
      title: payload.title,
      categoryId: payload.categoryId || null,
      tags: payload.tags || [],
      note: payload.note || '',
      snippet: {
        content: payload.text || '',
        format: payload.language || 'text'
      },
      blocks: payload.blocks || []
    })
    store.items.unshift(normalized)
    saveStore(store)
    return {
      ok: true,
      saved: maskItemForMcp(normalized)
    }
  }

  throw new Error(`未知操作: ${action}`)
}

async function main() {
  let raw = ''
  for await (const chunk of process.stdin) {
    raw += chunk.toString('utf-8')
  }
  const payload = raw.trim() ? JSON.parse(raw) : {}
  const result = handleAction(payload)
  process.stdout.write(`__TOOLBOX_RESULT__:${JSON.stringify(result)}\n`)
}

main().catch((err) => {
  process.stdout.write(
    `__TOOLBOX_RESULT__:${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`
  )
  process.exitCode = 1
})
