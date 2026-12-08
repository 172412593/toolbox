import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Square } from 'lucide-react'
import type { PythonRunResult, PythonStreamEvent } from '@shared/types'
import { CodeEditor } from '@renderer/components/CodeEditor'
import { SplitPane } from '@renderer/components/SplitPane'
import { TerminalConsole } from '@renderer/components/TerminalConsole'
import {
  Button,
  Card,
  CopyButton,
  DropdownSelect,
  Kbd,
  SegmentedControl
} from '@renderer/components/ui'

type PresetId = 'streaming' | 'sysinfo' | 'pep723'

const PRESETS: Record<PresetId, { label: string; code: string; input: string }> = {
  streaming: {
    label: '流式进度',
    input: JSON.stringify(
      { items: ['Electron', 'React 19', 'CodeMirror 6', 'Python uv'], repeat: 3 },
      null,
      2
    ),
    code: `import json
import sys
import time

payload = json.loads(sys.stdin.read() or "{}")
items = payload.get("items", [])

print("开始处理任务，共", len(items), "项...")
for idx, item in enumerate(items, 1):
    print(f"[{idx}/{len(items)}] 正在处理: {item}")
    time.sleep(0.25)

summary = {
    "count": len(items),
    "uppercase": [str(x).upper() for x in items],
    "python_version": sys.version.split()[0],
}
print("__TOOLBOX_RESULT__:" + json.dumps(summary, ensure_ascii=False))
`
  },
  sysinfo: {
    label: '环境诊断',
    input: '{}',
    code: `import json
import os
import platform
import sys

info = {
    "python": sys.version,
    "executable": sys.executable,
    "platform": platform.platform(),
    "cwd": os.getcwd(),
    "encoding": sys.stdout.encoding,
}
print("已采集本机 Python 运行时信息")
print("__TOOLBOX_RESULT__:" + json.dumps(info, ensure_ascii=False))
`
  },
  pep723: {
    label: 'PEP 723 模板',
    input: JSON.stringify({ title: 'ToolBox + uv PEP 723' }, null, 2),
    code: `# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
# 在上方 dependencies 中声明第三方库（如 ["httpx", "pillow", "pydantic"]），
# uv 会在首次运行时自动创建隔离缓存环境并安装，不污染系统 Python。

import json
import sys

payload = json.loads(sys.stdin.read() or "{}")
title = payload.get("title", "Hello uv")
print(f"运行 PEP 723 脚本: {title}")
print("__TOOLBOX_RESULT__:" + json.dumps({"ok": True, "title": title}, ensure_ascii=False))
`
  }
}

export default function PythonLabPlugin() {
  const [preset, setPreset] = useState<PresetId>('streaming')
  const [code, setCode] = useState(PRESETS.streaming.code)
  const [jsonInput, setJsonInput] = useState(PRESETS.streaming.input)
  const [engine, setEngine] = useState<'auto' | 'uv' | 'python'>('auto')
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState<PythonStreamEvent[]>([])
  const [result, setResult] = useState<PythonRunResult | null>(null)
  const runIdRef = useRef<string | null>(null)

  useEffect(() => {
    const queue: PythonStreamEvent[] = []
    let rafId: number | null = null

    const flush = () => {
      rafId = null
      if (queue.length === 0) return
      const batch = queue.splice(0, queue.length)
      setLogs((prev) => {
        const merged = prev.concat(batch)
        return merged.length > 1500 ? merged.slice(-1500) : merged
      })
    }

    const off = window.toolbox.python.onStream((event) => {
      if (event.runId !== runIdRef.current) return
      queue.push(event)
      if (rafId === null) {
        rafId = requestAnimationFrame(flush)
      }
    })
    return () => {
      off()
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [])

  const selectPreset = (next: PresetId) => {
    setPreset(next)
    setCode(PRESETS[next].code)
    setJsonInput(PRESETS[next].input)
  }

  const handleRun = useCallback(async () => {
    if (running) return
    let parsedInput: unknown = {}
    if (jsonInput.trim()) {
      try {
        parsedInput = JSON.parse(jsonInput)
      } catch (err) {
        setLogs([
          {
            runId: 'parse_err',
            stream: 'stderr',
            data: `stdin JSON 解析失败: ${err instanceof Error ? err.message : String(err)}\n`,
            timestamp: Date.now()
          }
        ])
        return
      }
    }

    const runId = `py_lab_${Date.now()}`
    runIdRef.current = runId
    setRunning(true)
    setLogs([])
    setResult(null)

    try {
      const res = await window.toolbox.python.run({
        runId,
        code,
        input: parsedInput,
        engine
      })
      setResult(res)
    } finally {
      setRunning(false)
    }
  }, [running, jsonInput, code, engine])

  const handleCancel = async () => {
    if (runIdRef.current) {
      await window.toolbox.python.cancel(runIdRef.current)
    }
  }

  const structuredText =
    result?.result !== undefined
      ? JSON.stringify(result.result, null, 2)
      : result?.error
        ? JSON.stringify({ error: result.error }, null, 2)
        : ''

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<PresetId>
          value={preset}
          onChange={selectPreset}
          options={[
            { value: 'streaming', label: PRESETS.streaming.label },
            { value: 'sysinfo', label: PRESETS.sysinfo.label },
            { value: 'pep723', label: PRESETS.pep723.label }
          ]}
        />

        <div className="flex items-center gap-2">
          <DropdownSelect<'auto' | 'uv' | 'python'>
            value={engine}
            onChange={setEngine}
            align="right"
            options={[
              { value: 'auto', label: '引擎: 自动', hint: '优先 uv' },
              { value: 'uv', label: '引擎: uv run', hint: 'PEP 723' },
              { value: 'python', label: '引擎: 系统 Python', hint: 'python -u' }
            ]}
          />

          {running ? (
            <Button size="sm" variant="danger" onClick={handleCancel}>
              <Square className="h-3 w-3 fill-current" />
              停止运行
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={handleRun}>
              <Play className="h-3 w-3 fill-current" />
              运行
              <span className="ml-1 hidden items-center gap-0.5 opacity-60 sm:inline-flex">
                <span className="font-mono text-[10px]">Ctrl+↵</span>
              </span>
            </Button>
          )}
        </div>
      </div>

      {/* Draggable Split Workbench */}
      <div className="min-h-0 flex-1">
        <SplitPane
          direction="horizontal"
          initialRatio={0.56}
          minFirstPx={280}
          minSecondPx={260}
          first={
            <SplitPane
              direction="vertical"
              initialRatio={0.72}
              minFirstPx={160}
              minSecondPx={110}
              first={
                <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                  <div className="flex h-8.5 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-medium text-[var(--text-2)]">
                        script.py
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-3)]">
                        Python · PEP 723
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="hidden items-center gap-1 text-[10.5px] text-[var(--text-3)] md:flex">
                        <Kbd>Ctrl</Kbd>
                        <Kbd>↵</Kbd>
                        运行
                      </span>
                      <CopyButton text={code} />
                    </div>
                  </div>
                  <div className="min-h-0 flex-1">
                    <CodeEditor
                      value={code}
                      onChange={setCode}
                      language="python"
                      onRun={handleRun}
                    />
                  </div>
                </Card>
              }
              second={
                <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                  <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                      stdin · JSON
                    </span>
                    <CopyButton text={jsonInput} />
                  </div>
                  <div className="min-h-0 flex-1">
                    <CodeEditor
                      value={jsonInput}
                      onChange={setJsonInput}
                      language="json"
                      onRun={handleRun}
                    />
                  </div>
                </Card>
              }
            />
          }
          second={
            <SplitPane
              direction="vertical"
              initialRatio={0.56}
              minFirstPx={140}
              minSecondPx={140}
              first={
                <TerminalConsole
                  logs={logs}
                  running={running}
                  status={
                    result
                      ? {
                          ok: result.ok,
                          label: result.ok
                            ? result.engineUsed.toUpperCase()
                            : result.cancelled
                              ? 'CANCELLED'
                              : 'ERROR',
                          durationMs: result.durationMs
                        }
                      : null
                  }
                  onClear={() => setLogs([])}
                  placeholder="按 Ctrl+Enter 或点击“运行”查看实时流式输出..."
                />
              }
              second={
                <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                  <div className="flex h-8.5 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                      Structured Output · JSON
                    </span>
                    <CopyButton text={structuredText} />
                  </div>
                  <div className="min-h-0 flex-1">
                    {structuredText ? (
                      <CodeEditor value={structuredText} language="json" readOnly />
                    ) : (
                      <div className="flex h-full items-center justify-center bg-[var(--code-bg)] font-mono text-xs text-[var(--text-3)]">
                        输出 __TOOLBOX_RESULT__:&#123;...&#125; 将高亮显示于此
                      </div>
                    )}
                  </div>
                </Card>
              }
            />
          }
        />
      </div>
    </div>
  )
}
