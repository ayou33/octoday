import { StrategyDashboard } from './StrategyDashboard.tsx'
import { causeLabels, reviewCauses } from '../../shared/task-review.ts'
import { RefreshCw } from 'lucide-react'
import { DisclosureSummary } from '../components/ui.tsx'
import { useEffect, useState } from 'react'
import { read } from '../api.ts'
import type { QualityReport } from '../../shared/task-quality.ts'

function rate(label: string, count: number, total: number) {
  return { label, value: total ? Math.round(count * 100 / total) + '%' : '', sample: count + ' / ' + total }
}

function average(label: string, total: number, count: number, unit: string) {
  return { label, value: count ? Math.round(total / count).toLocaleString() + ' ' + unit : '', sample: count + ' 次' }
}

export function TaskQuality({ projectId, iterationId }: { projectId: string; iterationId?: string }) {
  const [open, setOpen] = useState(false)
  const [version, refresh] = useState(0)
  const [report, setReport] = useState<QualityReport>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setFailed(false)
    setReport(undefined)
    const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }) })
    read<QualityReport>('/task-quality?' + params, controller.signal)
      .then(value => { if (!controller.signal.aborted) setReport(value) })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [projectId, iterationId, open, version])
  const metrics = report && [
    rate('类型推测覆盖', report.inferred, report.goals),
    rate('类型一致率', report.matched, report.predicted),
    rate('首次人工验收通过', report.firstPassed, report.firstReviewed),
    rate('人工验收覆盖', report.reviewed, report.reviews),
    rate('测试命令通过', report.passedTests, report.tests),
    rate('关键资料返回正文', report.read, report.critical),
    average('平均准备耗时', report.preparationMs, report.measured, '毫秒'),
    average('平均提示词长度', report.promptChars, report.measured, '字符'),
  ]
  const available = metrics?.filter(item => item.value)
  const missing = metrics?.filter(item => !item.value)
  return <details className="panel task-quality" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>任务质量评估</DisclosureSummary>
    <div className="quality-body">
      <div className="quality-toolbar">
        <div className="quality-counts">
          {report?.tasks ? <>
            <span><b>{report.tasks}</b> 条记录</span>
            <span><b>{report.chains}</b> 条任务链</span>
            <span><b>{report.retries}</b> 次阶段重试</span>
            <span><b>{report.followups}</b> 次指定验收项续改</span>
          </> : failed ? <span role="alert">评估读取失败</span> : <span role="status">{report ? '暂无执行记录' : '正在统计…'}</span>}
        </div>
        <button type="button" className="button compact" disabled={!report && !failed} onClick={() => refresh(n => n + 1)}>
          <RefreshCw size={14} aria-hidden="true" />刷新统计
        </button>
      </div>
      {!!report?.tasks && <>
        {!!available?.length && <dl className="quality-metrics">
          {available.map(({ label, value, sample }) => <div key={label}>
            <dt>{label}</dt><dd><strong>{value}</strong><span>{sample}</span></dd>
          </div>)}
        </dl>}
        {!!missing?.length && <p className="caption quality-empty">暂无样本 · {missing.map(item => item.label).join('、')}</p>}
        {!!report.tracked && <p className="quality-counts">
          <span>阶段尝试 {report.tracked} 次</span><span>需求冲突提示 {report.conflicts} 次</span>
          <span>读取失败 {report.failed} 次</span><span>重复读取同页 {report.repeatedPages} 次</span>
        </p>}
      </>}
      {report?.strategy && <StrategyDashboard projectId={projectId} data={report.strategy} changed={setting =>
        setReport(current => current && { ...current, strategy: { ...current.strategy, setting } })} />}
      {!!report?.tasks && report.outcomes && <details className="quality-notes">
        <DisclosureSummary>实际结果 · 验收依据与经验反馈</DisclosureSummary>
        {report.outcomes.linked ? <p>关联依据的 {report.outcomes.linked} 项验收中，{report.outcomes.delivered} 项有正文或节选送达记录，
          {report.outcomes.evidence} 项关联了变更文件或测试结果。送达不代表已采纳。</p> : <p>暂无关联依据的验收项。</p>}
        <p>经验反馈 · 有帮助 {report.outcomes.helpful} 次，不适用 {report.outcomes.inapplicable} 次。每条经验每个任务版本计一次。</p>
        <p>人工标记 · {reviewCauses.filter(key => report.outcomes.causes[key]).map(key =>
          causeLabels[key] + ' ' + report.outcomes.causes[key] + ' 项').join('、') || '暂无未通过原因'}</p>
        {([2, 3] as const).map(version => {
          const group = report.outcomes.versions[version]
          return <p key={version}>策略 V{version} · {group.tasks} 条任务，{group.retries} 次阶段重试，
            {group.first ? '首次验收通过 ' + group.passed + ' / ' + group.first + ' 项' : '暂无首次验收样本'}</p>
        })}
        <p>按执行时记录的策略版本分组，排除指定验收项续改、无版本和混用多个版本的任务。首次验收排除标为新增需求的项。各组任务不同，不能据此判断因果。</p>
      </details>}
      {!!report?.tasks && report.learning && <details className="quality-notes">
        <DisclosureSummary>学习效果 · {report.learning.rules.length} 个经验版本 · {report.learning.materials.length} 项要素</DisclosureSummary>
        <p>按任务链去重统计读取和重复问题。首次验收排除指定验收项续改和新增需求。共同出现不代表经验导致了结果。</p>
        <div className="learning-results">
          <div><strong>未通过原因与复验</strong>
            {reviewCauses.map(cause => {
              const row = report.learning.outcomes[cause]
              return row && <div key={cause}>{causeLabels[cause]}<small>首次未通过 {row.failed} 项 · 指定续改 {row.followups} 项 · 目前通过 {row.corrected} 项</small></div>
            })}
            {!Object.keys(report.learning.outcomes).length && <small>暂无标明原因的首次未通过记录</small>}
          </div>
          <div><strong>经验与验收</strong>
            {report.learning.rules.map(row => <div key={row.id + ':' + row.revision}>
              {row.label}<small>版本 {row.revision} · {row.tasks} 次任务 · {row.chains} 条任务链
                {row.first ? ' · 首次通过 ' + row.passed + ' / ' + row.first + ' 项' : ' · 暂无首次验收'}
                {row.cause && ' · 单独使用时「' + causeLabels[row.cause] + '」涉及 ' + row.repeated + ' 条同类任务链'}</small>
            </div>)}
            {!report.learning.rules.length && <small>暂无使用记录</small>}
          </div>
          <div><strong>要素使用情况</strong>
            {report.learning.materials.map(row => <div key={row.id}>
              {row.label || '已移除的要素'}<small>读取正文 {row.reads} 条链 · 读取且关联验收通过 {row.passed} 条链 · 漏核对 {row.missed} 条链</small>
            </div>)}
            {!report.learning.materials.length && <small>暂无正文读取或漏核对记录</small>}
          </div>
        </div>
      </details>}
      {!!report?.goals && report.replay && <details className="quality-notes">
        <DisclosureSummary>离线回放 · 旧规则与当前规则</DisclosureSummary>
        <p>可推测类型的目标从 {report.replay.oldInferred} 条变为 {report.inferred} 条，共 {report.goals} 条。推测结果变化 {report.replay.changed} 条。</p>
        <p>{report.labeled ? <>以全部 {report.labeled} 条指定内置类型的记录为准，一致数从 {report.replay.oldMatched} 变为 {report.matched}，
          新增一致 {report.replay.gained} 条，失去一致 {report.replay.lost} 条。未推测出类型也计入分母。</> : '暂无指定内置类型的记录。'}</p>
        <p>{report.replay.readItems ? <>在 {report.replay.rankings} 次尝试中，返回过正文的 {report.replay.readItems} 项资料，
          仅按名称排序进入前五的数量从 {report.replay.oldTop} 变为 {report.replay.newTop}。</> : '暂无可比较的资料读取样本。'}</p>
        <p>两版使用相同的目标前 4,000 字。资料比较仅统计候选超过 5 项且有正文读取的非手写尝试，每次按资料去重。
          不读取原文、不执行任务。指定类型和读取行为仅供参考，不能证明交付正确。</p>
      </details>}
      <details className="quality-notes">
        <DisclosureSummary>统计说明 · {iterationId ? '本迭代' : '本项目（含迭代）'}最近 100 条</DisclosureSummary>
        <p>按更新时间选取已结束、未归档的执行记录。补充消息不单独计数，旧记录缺少的指标不计入分母。</p>
        <p>类型推测只回放目标前 4,000 字，不含纯图片任务。一致率只比较已指定内置类型{report?.labeled ? '的 ' + report.labeled + ' 条记录' : '的记录'}中可推测的部分。指定类型可能来自默认设置。</p>
        <p>首次验收只统计有首次结论的原验收项，排除新增需求。验收覆盖按每次任务分别统计{report?.reviews ? '，其中 ' + report.passed + ' 项通过' : ''}。测试通过仅代表退出码为零。</p>
        <p>准备耗时包含阶段开始到首次提交前的等待，提示词长度只统计正文。</p>
        <p>资料读取按阶段尝试逐项统计，重复读取指同一入口重复返回相同页码。{report?.critical ? '另有 ' + report.sent + ' 项随提示词全文发送，可能与详情读取重叠。' : ''}无法判断是否理解或采纳。</p>
      </details>
    </div>
  </details>
}
