export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function highlightVarsInsideEscaped(escapedText) {
  if (!escapedText.includes('{{')) return escapedText
  return escapedText.replace(
    /\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/g,
    (m) => `<span class="tok-var">${m}</span>`
  )
}

function runTokenizer(raw, tokenRe, classify) {
  const src = String(raw ?? '')
  let out = ''
  let lastIndex = 0
  let m
  tokenRe.lastIndex = 0
  while ((m = tokenRe.exec(src)) !== null) {
    if (m[0].length === 0) {
      tokenRe.lastIndex += 1
      continue
    }
    if (m.index > lastIndex) out += escapeHtml(src.slice(lastIndex, m.index))
    out += classify(m)
    lastIndex = tokenRe.lastIndex
  }
  if (lastIndex < src.length) out += escapeHtml(src.slice(lastIndex))
  return out
}

export function highlightJson(raw, { highlightVars = false } = {}) {
  const tokenRe = highlightVars
    ? /("(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"\r\n])*"(\s*:)?|\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|[{}[\],:])/g
    : /("(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"\r\n])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|[{}[\],:])/g

  return runTokenizer(raw, tokenRe, (m) => {
    const tok = m[0]
    if (tok.startsWith('"')) {
      if (m[2]) {
        const keyPart = tok.slice(0, tok.length - m[2].length)
        const colonPart = m[2]
        return `<span class="jk">${escapeHtml(keyPart)}</span><span class="tok-punc">${escapeHtml(colonPart)}</span>`
      }
      const safe = escapeHtml(tok)
      return `<span class="js">${highlightVars ? highlightVarsInsideEscaped(safe) : safe}</span>`
    }
    if (highlightVars && tok.startsWith('{{')) {
      return `<span class="tok-var">${escapeHtml(tok)}</span>`
    }
    if (tok === 'true' || tok === 'false') return `<span class="jb">${tok}</span>`
    if (tok === 'null') return `<span class="jl">null</span>`
    if (/^[{}[\],:]$/.test(tok)) return `<span class="tok-punc">${tok}</span>`
    return `<span class="jn">${escapeHtml(tok)}</span>`
  })
}

export function highlightCurl(raw) {
  const tokenRe =
    /(#[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\bcurl(?:\.exe)?\b|https?:\/\/[^\s'"]+|(?:^|(?<=\s))(?:--[a-zA-Z0-9-]+|-[a-zA-Z]+)(?=\s|$|=)|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|\\(?=\s*(?:\r?\n|$)))/gm

  return runTokenizer(raw, tokenRe, (m) => {
    const tok = m[0]
    if (tok.startsWith('#')) return `<span class="tok-cmt">${escapeHtml(tok)}</span>`
    if (tok.startsWith("'") || tok.startsWith('"')) {
      const inner = highlightVarsInsideEscaped(escapeHtml(tok))
      return `<span class="js">${inner}</span>`
    }
    if (/^curl(?:\.exe)?$/i.test(tok)) return `<span class="tok-kw">${escapeHtml(tok)}</span>`
    if (/^https?:\/\//i.test(tok)) {
      return `<span class="jk">${highlightVarsInsideEscaped(escapeHtml(tok))}</span>`
    }
    if (tok.startsWith('-')) return `<span class="tok-fn">${escapeHtml(tok)}</span>`
    if (tok === '\\') return `<span class="tok-punc">\\</span>`
    return `<span class="jb">${escapeHtml(tok)}</span>`
  })
}

export function highlightJs(raw) {
  const tokenRe =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:const|let|var|await|async|new|return|if|else|try|catch|finally|function|import|from|export|typeof|throw)\b|\b(?:true|false)\b|\b(?:null|undefined)\b|\b(?:fetch|JSON|URLSearchParams|FormData|console|Headers|Response|Promise)\b|\b[a-zA-Z_$][\w$]*(?=\s*\()|\b[a-zA-Z_$][\w$]*(?=\s*:)|-?\b\d+(?:\.\d+)?\b|[{}()[\],;:=.])/g

  return runTokenizer(raw, tokenRe, (m) => {
    const tok = m[0]
    if (tok.startsWith('//') || tok.startsWith('/*')) {
      return `<span class="tok-cmt">${escapeHtml(tok)}</span>`
    }
    if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
      const restAfter = m.input.slice(m.index + tok.length)
      if (/^\s*:/.test(restAfter)) {
        return `<span class="jk">${highlightVarsInsideEscaped(escapeHtml(tok))}</span>`
      }
      return `<span class="js">${highlightVarsInsideEscaped(escapeHtml(tok))}</span>`
    }
    if (/^(?:const|let|var|await|async|new|return|if|else|try|catch|finally|function|import|from|export|typeof|throw)$/.test(tok)) {
      return `<span class="tok-kw">${tok}</span>`
    }
    if (tok === 'true' || tok === 'false') return `<span class="jb">${tok}</span>`
    if (tok === 'null' || tok === 'undefined') return `<span class="jl">${tok}</span>`
    if (/^-?\d/.test(tok)) return `<span class="jn">${tok}</span>`
    if (/^[{}()[\],;:=.]$/.test(tok)) return `<span class="tok-punc">${tok}</span>`
    // Distinguish key (`foo` before `:`) vs function/builtin
    const nextChar = m.input[m.index + tok.length]
    const restAfter = m.input.slice(m.index + tok.length)
    if (/^\s*:/.test(restAfter)) return `<span class="jk">${escapeHtml(tok)}</span>`
    if (nextChar === '(' || /^\s*\(/.test(restAfter) || /^(?:fetch|JSON|URLSearchParams|FormData|console|Headers|Response|Promise)$/.test(tok)) {
      return `<span class="tok-fn">${escapeHtml(tok)}</span>`
    }
    return escapeHtml(tok)
  })
}

export function highlightPython(raw) {
  const tokenRe =
    /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:import|from|as|def|return|with|if|else|elif|for|in|try|except|finally|and|or|not|pass|raise)\b|\b(?:True|False)\b|\bNone\b|\b[a-zA-Z_]\w*(?=\s*\()|\b[a-zA-Z_]\w*(?=\s*=(?!=))|-?\b\d+(?:\.\d+)?\b|[{}()[\],:=.])/g

  return runTokenizer(raw, tokenRe, (m) => {
    const tok = m[0]
    if (tok.startsWith('#')) return `<span class="tok-cmt">${escapeHtml(tok)}</span>`
    if (tok.startsWith('"') || tok.startsWith("'")) {
      const restAfter = m.input.slice(m.index + tok.length)
      if (/^\s*:/.test(restAfter)) {
        return `<span class="jk">${highlightVarsInsideEscaped(escapeHtml(tok))}</span>`
      }
      return `<span class="js">${highlightVarsInsideEscaped(escapeHtml(tok))}</span>`
    }
    if (/^(?:import|from|as|def|return|with|if|else|elif|for|in|try|except|finally|and|or|not|pass|raise)$/.test(tok)) {
      return `<span class="tok-kw">${tok}</span>`
    }
    if (tok === 'True' || tok === 'False') return `<span class="jb">${tok}</span>`
    if (tok === 'None') return `<span class="jl">None</span>`
    if (/^-?\d/.test(tok)) return `<span class="jn">${tok}</span>`
    if (/^[{}()[\],:=.]$/.test(tok)) return `<span class="tok-punc">${tok}</span>`
    const restAfter = m.input.slice(m.index + tok.length)
    if (/^\s*\(/.test(restAfter)) return `<span class="tok-fn">${escapeHtml(tok)}</span>`
    if (/^\s*=(?!=)/.test(restAfter)) return `<span class="jk">${escapeHtml(tok)}</span>`
    return escapeHtml(tok)
  })
}

function highlightTagInternals(tagBody) {
  const attrRe = /([a-zA-Z_:][\w:.-]*)(\s*=\s*)("(?:[^"]*)"|'(?:[^']*)'|[^\s>]+)?/g
  return runTokenizer(tagBody, attrRe, (m) => {
    const attrName = m[1]
    const eq = m[2] || ''
    const attrVal = m[3] || ''
    let res = `<span class="jk">${escapeHtml(attrName)}</span>`
    if (eq) res += `<span class="tok-punc">${escapeHtml(eq)}</span>`
    if (attrVal) res += `<span class="js">${escapeHtml(attrVal)}</span>`
    return res
  })
}

export function highlightMarkup(raw) {
  const tokenRe = /(<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>|<\/?[a-zA-Z][\w:-]*[\s\S]*?\/?>)/gi
  return runTokenizer(raw, tokenRe, (m) => {
    const tok = m[0]
    if (tok.startsWith('<!--')) return `<span class="tok-cmt">${escapeHtml(tok)}</span>`
    if (/^<!DOCTYPE/i.test(tok) || tok.startsWith('<?')) {
      return `<span class="tok-kw">${escapeHtml(tok)}</span>`
    }
    const tagMatch = tok.match(/^(<\/?)([a-zA-Z][\w:-]*)([\s\S]*?)(\/?>)$/)
    if (!tagMatch) return escapeHtml(tok)
    const [, openBracket, tagName, attrs, closeBracket] = tagMatch
    return (
      `<span class="tok-punc">${escapeHtml(openBracket)}</span>` +
      `<span class="tok-tag">${escapeHtml(tagName)}</span>` +
      (attrs ? highlightTagInternals(attrs) : '') +
      `<span class="tok-punc">${escapeHtml(closeBracket)}</span>`
    )
  })
}

export function highlightCodeByLang(code, lang) {
  if (lang === 'curl') return highlightCurl(code)
  if (lang === 'fetch' || lang === 'js' || lang === 'javascript') return highlightJs(code)
  if (lang === 'python') return highlightPython(code)
  if (lang === 'json') return highlightJson(code)
  if (lang === 'html' || lang === 'xml') return highlightMarkup(code)
  return escapeHtml(code)
}
