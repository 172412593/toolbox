import { useEffect, useMemo, useRef, useState } from 'react'
import type { BuiltinPluginComponentProps } from '@renderer/lib/plugin-registry'
import {
  ArrowDownAZ,
  FolderOpen,
  Minimize2,
  Sparkles,
  Trash2,
  WrapText
} from 'lucide-react'
import { CodeEditor } from '@renderer/components/CodeEditor'
import { JsonTreeView } from '@renderer/components/JsonTreeView'
import { SplitPane } from '@renderer/components/SplitPane'
import {
  Button,
  Card,
  CopyButton,
  SegmentedControl
} from '@renderer/components/ui'

const SAMPLE_JSON = `{
  "app": "ToolBox",
  "version": "0.1.0",
  "runtime": {
    "desktop": "Electron",
    "ui": "React 19 + CodeMirror 6",
    "python": "uv (PEP 723)"
  },
  "plugins": [
    { "id": "json-studio", "type": "web", "enabled": true },
    { "id": "python-lab", "type": "python", "enabled": true },
    { "id": "ext-python-text-stats", "type": "external", "enabled": true }
  ],
  "limits": {
    "maxWorkers": 4,
    "timeoutMs": 300000
  }
}`

type OutputTab = 'formatted' | 'tree' | 'typescript'

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key])
    }
    return sorted
  }
  return value
}

function inferTsType(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent)
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return 'unknown[]'
    const elementTypes = Array.from(new Set(value.map((v) => inferTsType(v, indent))))
    const inner = elementTypes.length === 1 ? elementTypes[0] : `(${elementTypes.join(' | ')})`
    return `${inner}[]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return 'Record<string, unknown>'
    const lines = entries.map(([k, v]) => {
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
      return `${pad}  ${safeKey}: ${inferTsType(v, indent + 1)}`
    })
    return `{\n${lines.join('\n')}\n${pad}}`
  }
  return typeof value
}

function countNodes(value: unknown): number {
  if (value === null || typeof value !== 'object') return 1
  if (Array.isArray(value)) return value.reduce((acc, item) => acc + countNodes(item), 1)
  return Object.values(value as Record<string, unknown>).reduce<number>(
    (acc, item) => acc + countNodes(item),
    1
  )
}

export default function JsonStudioPlugin({ incomingTransfer }: BuiltinPluginComponentProps) {
  const [input, setInput] = useState(SAMPLE_JSON)
  const lastTransferSeqRef = useRef(0)
  useEffect(() => {
    if (!incomingTransfer || incomingTransfer.seq === lastTransferSeqRef.current) return
    lastTransferSeqRef.current = incomingTransfer.seq
    if (incomingTransfer.payload.text) {
      setInput(incomingTransfer.payload.text)
    }
  }, [incomingTransfer])
  const [outputTab, setOutputTab] = useState<OutputTab>('formatted')
  const [indent, setIndent] = useState<'2' | '4'>('2')
  const [minified, setMinified] = useState(false)
  const [wrap, setWrap] = useState(false)

  const indentNum = Number(indent)

  const parsed = useMemo(() => {
    if (!input.trim()) {
      return { ok: true as const, value: null, error: null, empty: true }
    }
    try {
      return { ok: true as const, value: JSON.parse(input), error: null, empty: false }
    } catch (err) {
      return {
        ok: false as const,
        value: null,
        error: err instanceof Error ? err.message : String(err),
        empty: false
      }
    }
  }, [input])

  const formattedOutput = useMemo(() => {
    if (!parsed.ok || parsed.empty) return ''
    if (outputTab === 'typescript') {
      return `export interface RootObject ${inferTsType(parsed.value, 0)}\n`
    }
    return minified
      ? JSON.stringify(parsed.value)
      : JSON.stringify(parsed.value, null, indentNum)
  }, [parsed, outputTab, minified, indentNum])

  const handleFormatInPlace = () => {
    if (!parsed.ok || parsed.empty) return
    setMinified(false)
    setInput(JSON.stringify(parsed.value, null, indentNum))
  }

  const handleSortKeys = () => {
    if (!parsed.ok || parsed.empty) return
    setMinified(false)
    setInput(JSON.stringify(sortKeysDeep(parsed.value), null, indentNum))
  }

  const handleImportFile = async () => {
    const filePath = await window.toolbox.app.pickPath({
      title: '导入 JSON 文件',
      mode: 'file',
      filters: [{ name: 'JSON', extensions: ['json', 'jsonc', 'txt'] }]
    })
    if (!filePath) return
    const res = await window.toolbox.app.readTextFile(filePath)
    if (res.ok && res.content !== undefined) {
      setInput(res.content)
      setMinified(false)
    }
  }

  const byteSize = useMemo(() => new Blob([input]).size, [input])
  const nodeCount = useMemo(
    () => (parsed.ok && !parsed.empty ? countNodes(parsed.value) : 0),
    [parsed]
  )

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Pro Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="primary" size="sm" onClick={handleFormatInPlace} disabled={!parsed.ok}>
            <Sparkles className="h-3.5 w-3.5" />
            美化输入
          </Button>
          <Button
            variant={minified ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => {
              setOutputTab('formatted')
              setMinified((m) => !m)
            }}
            disabled={!parsed.ok}
          >
            <Minimize2 className="h-3.5 w-3.5" />
            {minified ? '已压缩' : '压缩输出'}
          </Button>
          <Button variant="secondary" size="sm" onClick={handleSortKeys} disabled={!parsed.ok}>
            <ArrowDownAZ className="h-3.5 w-3.5" />
            键名排序
          </Button>
          <Button variant="secondary" size="sm" onClick={handleImportFile}>
            <FolderOpen className="h-3.5 w-3.5" />
            导入文件
          </Button>

          <SegmentedControl<'2' | '4'>
            value={indent}
            onChange={(val) => {
              setIndent(val)
              setMinified(false)
            }}
            options={[
              { value: '2', label: '2 空格' },
              { value: '4', label: '4 空格' }
            ]}
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--text-3)]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${parsed.ok ? 'bg-emerald-500' : 'bg-red-500'}`}
            />
            {parsed.ok ? `Valid · ${nodeCount} 节点 · ${byteSize} B` : 'Syntax Error'}
          </span>

          <Button
            size="xs"
            variant={wrap ? 'secondary' : 'ghost'}
            onClick={() => setWrap((w) => !w)}
            title="切换自动换行"
          >
            <WrapText className="h-3 w-3" />
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setInput('')} title="清空">
            <Trash2 className="h-3 w-3" />
          </Button>
          <CopyButton text={formattedOutput} label="复制输出" />
        </div>
      </div>

      {!parsed.ok && (
        <div className="shrink-0 rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3.5 py-2 font-mono text-xs text-red-500 dark:text-red-400">
          SyntaxError: {parsed.error}
        </div>
      )}

      {/* Draggable Dual-Pane IDE Workbench */}
      <div className="min-h-0 flex-1">
        <SplitPane
          direction="horizontal"
          initialRatio={0.48}
          minFirstPx={240}
          minSecondPx={240}
          first={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                  Source · JSON
                </span>
                <span className="font-mono text-[10.5px] text-[var(--text-3)]">
                  Ctrl+F 查找替换
                </span>
              </div>
              <div className="min-h-0 flex-1">
                <CodeEditor
                  value={input}
                  onChange={setInput}
                  language="json"
                  lineWrapping={wrap}
                  placeholder="粘贴或输入 JSON..."
                />
              </div>
            </Card>
          }
          second={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3">
                <SegmentedControl<OutputTab>
                  value={outputTab}
                  onChange={setOutputTab}
                  options={[
                    { value: 'formatted', label: '高亮视图' },
                    { value: 'tree', label: '树形检查' },
                    { value: 'typescript', label: 'TS 类型' }
                  ]}
                />
                <CopyButton
                  text={
                    outputTab === 'tree' && parsed.ok && !parsed.empty
                      ? JSON.stringify(parsed.value, null, indentNum)
                      : formattedOutput
                  }
                />
              </div>

              <div className="min-h-0 flex-1">
                {outputTab === 'tree' ? (
                  parsed.ok && !parsed.empty ? (
                    <JsonTreeView data={parsed.value} />
                  ) : (
                    <div className="flex h-full items-center justify-center bg-[var(--code-bg)] text-xs text-[var(--text-3)]">
                      {parsed.ok ? '输入有效 JSON 后可交互展开树形结构' : '请先修复左侧 JSON 语法错误'}
                    </div>
                  )
                ) : (
                  <CodeEditor
                    value={formattedOutput}
                    language={outputTab === 'typescript' ? 'typescript' : 'json'}
                    readOnly
                    lineWrapping={wrap || minified}
                  />
                )}
              </div>
            </Card>
          }
        />
      </div>
    </div>
  )
}
