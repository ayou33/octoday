import { useEffect, useState } from 'react'
import type { Resource } from '../../shared/contracts.ts'
import { effectiveFacts, factConflicts, linkError, resourceIssues, retired } from '../../shared/facts.ts'
import type { QualityReport } from '../../shared/task-quality.ts'
import { request, read } from '../api.ts'
import { Check, DisclosureSummary, Field } from '../components/ui.tsx'

function label(item: Resource) {
  return (item.iterationId ? '迭代' : '项目') + ' · ' + item.name
}

export function ResourceFields({ item, resources, change }: {
  item: Resource; resources: Resource[]; change: (item: Resource) => void
}) {
  const others = resources.filter(other => other.id !== item.id)
  const candidates = others.filter(other => other.factStatus && !retired(other))
  const linked = item.relatedIds ?? []
  const error = linkError(item, resources)
  const conflicts = item.factStatus && factConflicts(effectiveFacts([...others, item]))
  const options = others.slice().sort((a, b) => Number(!!item.module && b.module === item.module) - Number(!!item.module && a.module === item.module))
  return <>
    {item.factStatus && <Field label="事实标识" detail="同一条要求的不同版本填同一个标识。都留空时，系统按业务模块和名称匹配。">
      <input maxLength={150} value={item.factKey ?? ''} placeholder="如 payment.timeout"
        onChange={e => change({ ...item, factKey: e.target.value || undefined })} />
    </Field>}
    {item.factStatus === 'confirmed' && <Field label="明确替代" detail="选择旧要求。当前阶段能同时使用新旧两条时，以新要求为准，旧要求仅供查阅。">
      <select value={item.replacesId ?? ''} onChange={e => change({ ...item, replacesId: e.target.value || undefined })}>
        <option value="">不替代其他事实</option>
        {item.replacesId && !candidates.some(other => other.id === item.replacesId) && <option value={item.replacesId}>原事实已移除或停用</option>}
        {candidates.map(other => <option key={other.id} value={other.id}>{label(other)} · {other.value.slice(0, 40)}</option>)}
      </select>
    </Field>}
    {error && <p role="alert" className="scope-conflict">{error}</p>}
    {item.factStatus !== 'conflict' && conflicts && conflicts.has(item.id) && <p className="scope-conflict">同一条要求有不同说法，请核对后再决定用哪一条。</p>}
    <details className="resource-detail resource-organization">
      <DisclosureSummary>
        <span className="resource-organization-title">业务模块与关联</span>
        <span className="resource-organization-meta">
          <span title={item.module}>{item.module || '未设置模块'}</span>
          <span>· {linked.length} 项关联</span>
        </span>
      </DisclosureSummary>
      <div className="resource-organization-body">
        <div className="form-columns">
          <Field label="业务模块" detail="同模块要素优先列出"><input maxLength={150} placeholder="如 奖励领取" value={item.module ?? ''}
            onChange={e => change({ ...item, module: e.target.value || undefined })} /></Field>
          <Field label="业务标签" detail="用逗号分隔，最多 20 个"><input value={item.tags?.join('，') ?? ''}
            placeholder="如 金币，余额刷新" onChange={e => change({ ...item, tags: e.target.value.split(/[,，]/) })} /></Field>
        </div>
        <div className="resource-links" role="group" aria-label="关联要素">
          <div className="resource-links-head">
            <strong>关联要素</strong>
            <span className="chip">{linked.length ? `已选 ${linked.length} 项` : `${options.length} 项可选`}</span>
          </div>
          <p className="caption resource-links-note">关联只影响已授权资料的排序，不会扩大阶段范围。</p>
          {options.length ? <ul className="resource-links-list">
            {options.map(other => <li key={other.id}><Check checked={linked.includes(other.id)}
              onChange={on => change({ ...item, relatedIds: on ? [...linked, other.id] : linked.filter(id => id !== other.id) })}>
              {label(other)}{other.module && ' · ' + other.module}
            </Check></li>)}
          </ul> : <p className="caption resource-links-empty">暂无可关联的其他要素。</p>}
          {linked.some(id => !others.some(other => other.id === id)) && <button type="button" className="button compact"
            onClick={() => change({ ...item, relatedIds: linked.filter(id => others.some(other => other.id === id)) })}>清理失效关联</button>}
        </div>
      </div>
    </details>
  </>
}

function Availability({ item }: { item: Resource }) {
  const [status, setStatus] = useState('')
  async function check() {
    setStatus('检查中…')
    try {
      const result = await request<{ available: boolean }>('/resource-health/' + encodeURIComponent(item.id), 'POST', {}, AbortSignal.timeout(15000))
      setStatus(result.available ? '可用' : item.kind === 'file' ? '请检查本地路径' : '请检查地址、权限或账户')
    } catch { setStatus('检查失败，请重试') }
  }
  return <li><strong>{label(item)}</strong><div className="action-row"><button type="button" className="button compact" disabled={status === '检查中…'} onClick={check}>
    {item.kind === 'file' ? '检查路径' : '试读在线正文'}</button> {status && <span role="status">{status}</span>}</div></li>
}

function RecentUsage({ resources, iterationId }: { resources: Resource[]; iterationId?: string }) {
  const [report, setReport] = useState<QualityReport>()
  const [failed, setFailed] = useState(false)
  const projectId = resources[0].projectId
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }) })
    read<QualityReport>('/task-quality?' + params, controller.signal).then(setReport)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [projectId, iterationId])
  if (!report?.tracked) return <p>{failed ? '近期记录读取失败' : report ? '暂无资料使用记录' : '正在核对近期记录…'}</p>
  const observed = new Set(report.observed)
  const missing = effectiveFacts(resources).filter(item => !retired(item) && !observed.has(item.id))
  return <p>最近 {report.tasks} 条已结束记录中，{report.tracked} 次尝试有追踪数据。
    {missing.length ? '未观察到正文发送、会话继承或成功查阅的要素有 ' + missing.map(label).join('、') + '。' : '每项有效资料均有记录。'}
    直接读取工作区文件无法统计。</p>
}

export function ResourceHealth({ resources, frozen, iterationId }: { resources: Resource[]; frozen: boolean; iterationId?: string }) {
  const [open, setOpen] = useState(false)
  const issues = open ? resourceIssues(resources) : []
  const checkable = !frozen && open ? resources.filter(item => item.kind === 'file' || (item.kind === 'url' && item.fetch)) : []
  return <details className="project-disclosure resource-health" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>要素检查 · {resources.length} 项{iterationId && '（含项目要素）'}
      {open && <span className="chip">{issues.length ? issues.length + ' 条建议' : '未发现配置问题'}</span>}
    </DisclosureSummary>
    {open && <div className="resource-health-body">
      {!!issues.length && <ul>{issues.map(({ item, message }) => <li key={item.id + message}>
        <strong>{iterationId ? label(item) : item.name}</strong><span>{message}</span>
      </li>)}</ul>}
      {!!checkable.length && <>
        {checkable.some(item => item.kind === 'url') && <p>在线正文只在点击试读时访问。</p>}
        <ul>{checkable.map(item => <Availability key={JSON.stringify([item.id, item.value, item.accountId])} item={item} />)}</ul>
      </>}
      {!frozen && <RecentUsage resources={resources} iterationId={iterationId} />}
    </div>}
  </details>
}
