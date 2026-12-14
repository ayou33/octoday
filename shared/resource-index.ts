export type IndexEntry = {
  kind: '章节' | '规则' | '验收' | '接口' | '状态' | '待确认'
  line: number
  section?: string
  text: string
}

// Extract verbatim evidence only. Line numbers refer to the resolved plain text.
export function resourceIndex(content: string) {
  const entries: IndexEntry[] = []
  let section: string | undefined
  let line = 0
  for (const match of content.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    line++
    const text = match[1].trim()
    if (!text) continue
    const heading = text.match(/^#{1,6}\s+(.+)|^((?:第[一二三四五六七八九十\d]+[章节]|[一二三四五六七八九十]+、).{1,70})$/)
    const kind = heading ? '章节'
      : /待确认|未确定|待定|\bTBD\b/i.test(text) ? '待确认'
      : /验收|预期结果|检查项|^- \[[ xX]\]/.test(text) ? '验收'
      : /\b(?:GET|POST|PUT|DELETE|PATCH)\s+\/|接口路径|请求参数|响应字段/i.test(text) ? '接口'
      : /必须|不得|禁止|不能|不允许|仅限|只允许|需要|保持|不可/.test(text) ? '规则'
      : /状态|加载中|失败时|成功后|异常时|未开始|已结束/.test(text) ? '状态' : undefined
    if (!kind) continue
    if (heading) section = (heading[1] ?? heading[2]).slice(0, 80).toWellFormed()
    entries.push({ kind, line, section: heading ? undefined : section,
      text: text.length > 180 ? text.slice(0, 179).toWellFormed() + '…' : text })
    if (entries.length >= 512) break
  }
  return entries
}

export function indexLine(entry: IndexEntry) {
  return [entry.kind, '第 ' + entry.line + ' 行', entry.section, entry.text].filter(Boolean).join(' · ')
}
