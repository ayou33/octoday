import { useState } from 'react'
import { promptContextLabels } from '../../shared/prompt-context.ts'
import type { DraftPreview } from '../../shared/prompt-context.ts'
import type { Dispatch, Template } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'

export function DraftContextPreview({ input, template, hasImages }: { input: Dispatch; template?: Template; hasImages: boolean }) {
  const stages = template ? template.stages.flatMap((stage, index) => stage.kind === 'agent' || stage.analyzeTest
    ? [{ index, name: stage.name }] : []) : [{ index: 0, name: '任务执行' }]
  const [selection, setSelection] = useState<number>()
  const [state, setState] = useState<{ key: string; result?: DraftPreview; error?: string }>()
  const stage = stages.find(item => item.index === selection)?.index ?? stages[0]?.index
  const body = { ...input, stage }
  const key = JSON.stringify(body)
  const current = state?.key === key ? state : undefined
  const result = current?.result
  const busy = !!current && !current.result && !current.error
  async function preview() {
    const pending = { key }
    setState(pending)
    try {
      const result = await request<DraftPreview>('/runs/context-preview', 'POST', body, AbortSignal.timeout(25_000))
      setState(previous => previous === pending ? { key, result } : previous)
    } catch (error) {
      setState(previous => previous === pending ? { key, error: message(error) } : previous)
    }
  }
  if (!stages.length) return null
  const grouped = new Map<string, number>()
  for (const item of result?.items ?? []) {
    const label = promptContextLabels[item.status]
    grouped.set(label, (grouped.get(label) ?? 0) + 1)
  }
  const missing = result?.items.filter(item => item.status === 'unavailable').length
  return <details className="optional-fields">
    <DisclosureSummary>执行前资料预览</DisclosureSummary>
    <div className="optional-body">
      <div className="action-row">
        {template && <select aria-label="预览阶段" value={stage} onChange={event => setSelection(Number(event.target.value))}>
          {stages.map(item => <option key={item.index} value={item.index}>{item.index + 1} · {item.name}</option>)}
        </select>}
        <button className="button compact" type="button" disabled={busy || (!input.goal && !hasImages)} onClick={() => void preview()}>
          {busy ? '正在预览…' : result ? '重新预览' : '预览本阶段'}
        </button>
      </div>
      <p className="caption">填写目标后可查看本阶段预计使用的资料。预览只在本机组装，不执行任务、不抓取在线正文。按每 3 个字符约 1 token 粗估，不含图片、系统指令、后续读取和运行时产生的内容。</p>
      <ErrorLine text={current?.error ?? ''} />
      {result && <>
        <strong>{result.api ? '厂商 API' : '本机 Agent'} · {result.executor} · {result.text.length.toLocaleString()} 字符 · 约 {Math.ceil(result.text.length / 3).toLocaleString()} tokens</strong>
        {result.focusHint && <p className="caption">任务理解（供核对） · {result.focusHint}</p>}
        {!!grouped.size && <p className="caption">{[...grouped].map(([label, count]) => label + ' ' + count + ' 项').join(' · ')}</p>}
        {!!missing && <p className="error-line">{missing} 项资料未能读取，请核对来源。</p>}
        {result.items.map((item, i) => <details key={item.id + i} className="event-item">
          <summary>{[item.source, item.label, promptContextLabels[item.status]].filter(Boolean).join(' · ')}</summary>
          {item.reason && <p>{item.reason}</p>}
          {item.detail && <p>{item.detail}</p>}
          {!!item.evidence?.length && <><strong>原文索引</strong>{item.evidence.map(line => <p key={line}>{line}</p>)}</>}
          {item.excerpt ? <><p className="caption">来源内容 · {item.chars} 字符{(item.chars ?? 0) > item.excerpt.length && '，仅展示开头'}</p>
            <pre className="draft-source">{item.excerpt}</pre></> : <p className="caption">{promptContextLabels[item.status]}</p>}
        </details>)}
        <details className="event-item"><summary>查看预计提示词</summary>
          <p className="caption">资料链接在任务创建后生效，在线正文和前序阶段输出以实际执行为准。</p>
          <pre className="draft-source">{result.text}</pre>
        </details>
      </>}
    </div>
  </details>
}
