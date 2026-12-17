import { tr } from '../i18n/index.ts'
const extensions = new Map(Object.entries({
  javascript: 'js', typescript: 'ts', python: 'py', markdown: 'md', yaml: 'yml', rust: 'rs',
  ...Object.fromEntries('js ts jsx tsx py md yml json csv sql css html xml go java cpp c rs diff patch'.split(' ').map(ext => [ext, ext])),
}))

export function snippetName(language: string) {
  return tr('run.snippet') + (extensions.get(language.toLowerCase()) ?? 'txt')
}

export function downloadText(filename: string, text: string) {
  const type = filename.endsWith('.md') ? 'text/markdown' : 'text/plain'
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  try { link.click() } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
