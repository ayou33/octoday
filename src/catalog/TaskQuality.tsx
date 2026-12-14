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
      <details className="quality-notes">
        <DisclosureSummary>统计说明 · {iterationId ? '本迭代' : '本项目（含迭代）'}最近 100 条</DisclosureSummary>
        <p>按更新时间选取已结束、未归档的执行记录。补充消息不单独计数，旧记录缺少的指标不计入分母。</p>
        <p>类型推测只回放目标前 4,000 字，不含纯图片任务。一致率只比较已指定内置类型{report?.labeled ? '的 ' + report.labeled + ' 条记录' : '的记录'}中可推测的部分。指定类型可能来自默认设置。</p>
        <p>首次验收只统计有首次结论的原验收项。验收覆盖按每次任务分别统计{report?.reviews ? '，其中 ' + report.passed + ' 项通过' : ''}。测试通过仅代表退出码为零。</p>
        <p>准备耗时包含阶段开始到首次提交前的等待，提示词长度只统计正文。</p>
        <p>资料读取按阶段尝试逐项统计，重复读取指同一入口重复返回相同页码。{report?.critical ? '另有 ' + report.sent + ' 项随提示词全文发送，可能与详情读取重叠。' : ''}无法判断是否理解或采纳。</p>
      </details>
    </div>
  </details>
}
