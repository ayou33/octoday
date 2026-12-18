type HastText = { type: 'text'; value: string }
type HastElement = {
  type: 'element'
  tagName: string
  properties?: { className?: string | number | boolean | Array<string | number> | null }
  children?: Array<HastText | { type: string }>
}

export type FencedCode = {
  language: string
  text: string
  citation?: { start: number; end: number; path: string; name: string }
  incomplete?: boolean
}

export function unbalancedBraces(text: string) {
  let depth = 0
  for (const character of text) {
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth < 0) return true
    }
  }
  return depth !== 0
}

function fileName(path: string) {
  const parts = path.replace(/\\/g, '/').split('/')
  return parts.at(-1) || path
}

export function fencedCodeFromNode(node: unknown): FencedCode | undefined {
  const code = node as HastElement | undefined
  if (!code || code.type !== 'element' || code.tagName !== 'code') return
  const className = code.properties?.className
  const classes = Array.isArray(className) ? className.map(String) : className == null || className === false ? [] : [String(className)]
  const languageClass = classes.find(name => name.startsWith('language-'))
  const rawLanguage = languageClass?.slice('language-'.length) ?? ''
  const text = (code.children ?? []).map(child => child.type === 'text' ? (child as HastText).value : '').join('')
  // CommonMark treats ```{ as an info string, so the opening brace is omitted from the body.
  if (rawLanguage === '{') {
    const restored = `{${text}`
    return { language: 'json', text: restored, incomplete: unbalancedBraces(restored) }
  }
  const citation = rawLanguage.match(/^(\d+):(\d+):(.*)$/)
  if (citation) {
    const path = citation[3]
    const extension = path.replace(/\\/g, '/').split('/').at(-1)?.split('.').at(-1)
    const language = extension && /^[\w+-]+$/.test(extension) ? extension : ''
    return {
      language,
      text,
      citation: { start: Number(citation[1]), end: Number(citation[2]), path, name: fileName(path) },
      incomplete: unbalancedBraces(text),
    }
  }
  const language = /^[\w+-]+$/.test(rawLanguage) ? rawLanguage : ''
  return { language, text, incomplete: unbalancedBraces(text) }
}
