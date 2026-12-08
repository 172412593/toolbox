import { useEffect, useRef } from 'react'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { python } from '@codemirror/lang-python'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting
} from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder
} from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { cn } from '../lib/cn'

export type CodeLanguage = 'json' | 'python' | 'typescript' | 'javascript' | 'plain'

interface CodeEditorProps {
  value: string
  onChange?: (value: string) => void
  language?: CodeLanguage
  readOnly?: boolean
  lineNumbers?: boolean
  lineWrapping?: boolean
  placeholder?: string
  onRun?: () => void
  className?: string
}

const studioSyntaxTheme = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-string)' },
  { tag: [t.number, t.integer, t.float], color: 'var(--syn-number)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--syn-property)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--syn-type)' },
  { tag: [t.bool, t.null, t.atom, t.self], color: 'var(--syn-bool)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.operator, t.compareOperator, t.logicOperator, t.arithmeticOperator], color: 'var(--syn-operator)' },
  { tag: [t.punctuation, t.brace, t.squareBracket, t.paren, t.separator], color: 'var(--syn-punct)' },
  { tag: [t.variableName], color: 'var(--text-1)' }
])

const studioBaseTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--code-bg)',
    color: 'var(--text-1)',
    height: '100%'
  },
  '.cm-content': {
    caretColor: 'var(--text-1)',
    padding: '10px 0'
  },
  '.cm-line': {
    padding: '0 12px'
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--text-1)',
    borderLeftWidth: '1.5px'
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--cm-selection) !important'
  },
  '.cm-selectionMatch': {
    backgroundColor: 'var(--cm-match)',
    borderRadius: '2px'
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--cm-active-line)'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--code-bg)',
    color: 'var(--text-3)',
    borderRight: '1px solid var(--border-hairline)',
    userSelect: 'none',
    paddingLeft: '4px'
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 8px 0 6px',
    minWidth: '34px',
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums'
  },
  '.cm-foldGutter .cm-gutterElement': {
    padding: '0 4px',
    cursor: 'pointer',
    color: 'var(--text-3)',
    fontSize: '11px'
  },
  '.cm-foldGutter .cm-gutterElement:hover': {
    color: 'var(--text-1)'
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--cm-active-line)',
    color: 'var(--text-2)'
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'var(--surface-3)',
    outline: '1px solid var(--border-strong)',
    borderRadius: '2px'
  },
  '.cm-placeholder': {
    color: 'var(--text-3)'
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--surface-1)',
    border: '1px solid var(--border-strong)',
    borderRadius: '8px',
    boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
    overflow: 'hidden'
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--text-1)'
  }
})

function resolveLanguageExtension(language: CodeLanguage): Extension {
  switch (language) {
    case 'json':
      return json()
    case 'python':
      return python()
    case 'typescript':
      return javascript({ typescript: true, jsx: true })
    case 'javascript':
      return javascript({ jsx: true })
    default:
      return []
  }
}

export function CodeEditor({
  value,
  onChange,
  language = 'plain',
  readOnly = false,
  lineNumbers: showLineNumbers = true,
  lineWrapping = false,
  placeholder = '',
  onRun,
  className
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onRunRef = useRef(onRun)

  const langCompartment = useRef(new Compartment())
  const readOnlyCompartment = useRef(new Compartment())
  const wrapCompartment = useRef(new Compartment())
  const gutterCompartment = useRef(new Compartment())
  const placeholderCompartment = useRef(new Compartment())

  onChangeRef.current = onChange
  onRunRef.current = onRun

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const runKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            if (onRunRef.current) {
              onRunRef.current()
              return true
            }
            return false
          }
        }
      ])
    )

    const extensions: Extension[] = [
      studioBaseTheme,
      syntaxHighlighting(studioSyntaxTheme),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      search({ top: true }),
      highlightSelectionMatches(),
      runKeymap,
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab
      ]),
      langCompartment.current.of(resolveLanguageExtension(language)),
      readOnlyCompartment.current.of([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        ...(readOnly ? [] : [highlightActiveLine(), highlightActiveLineGutter()])
      ]),
      wrapCompartment.current.of(lineWrapping ? EditorView.lineWrapping : []),
      gutterCompartment.current.of(
        showLineNumbers
          ? [
              lineNumbers(),
              foldGutter({
                openText: '▾',
                closedText: '▸'
              })
            ]
          : []
      ),
      placeholderCompartment.current.of(placeholder ? cmPlaceholder(placeholder) : []),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && onChangeRef.current) {
          onChangeRef.current(update.state.doc.toString())
        }
      })
    ]

    const state = EditorState.create({
      doc: value,
      extensions
    })

    const view = new EditorView({
      state,
      parent: host
    })

    viewRef.current = view

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // Mount once; updates are synced via compartments and state dispatch below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Sync external value changes without losing cursor when identical
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value }
      })
    }
  }, [value])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: langCompartment.current.reconfigure(resolveLanguageExtension(language))
    })
  }, [language])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyCompartment.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        ...(readOnly ? [] : [highlightActiveLine(), highlightActiveLineGutter()])
      ])
    })
  }, [readOnly])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapCompartment.current.reconfigure(
        lineWrapping ? EditorView.lineWrapping : []
      )
    })
  }, [lineWrapping])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: gutterCompartment.current.reconfigure(
        showLineNumbers
          ? [
              lineNumbers(),
              foldGutter({
                openText: '▾',
                closedText: '▸'
              })
            ]
          : []
      )
    })
  }, [showLineNumbers])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: placeholderCompartment.current.reconfigure(
        placeholder ? cmPlaceholder(placeholder) : []
      )
    })
  }, [placeholder])

  return (
    <div
      ref={hostRef}
      className={cn('relative h-full w-full min-h-0 overflow-hidden', className)}
    />
  )
}
