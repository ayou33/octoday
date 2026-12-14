import { useState } from 'react'
import { RotateCcw, Undo2 } from 'lucide-react'
import type { StrategyReport, StrategyRow, StrategySetting } from '../../shared/task-quality.ts'
import { taskTypeLabel } from '../../shared/context.ts'
import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'
import { pageHash } from '../routes.ts'

const modes = { baseline: '基础排序', adaptive: '学习排序' }
const dimensions = { mode: '排序策略', engine: '执行器与模型', prompt: '主提示词版本' }

function label(row: StrategyRow) {
  if (row.dimension === 'mode') return row.label === 'adaptive' ? modes.adaptive : modes.baseline
  if (row.dimension !== 'prompt') return row.label
  return row.label.replace(/^task-fresh /, '新会话 ').replace(/^task-resume /, '续接会话 ').replace(/^task-test /, '测试分析 ')
}

function rate(n: number, total: number) {
  return total ? Math.round(n * 100 / total) + '%（' + n + ' / ' + total + '）' : '暂无样本'
}

export function StrategyDashboard({ projectId, data, changed }: {
  projectId: string; data: StrategyReport; changed: (setting: StrategySetting) => void
}) {
  const [dimension, choose] = useState<StrategyRow['dimension']>('mode')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { paired, setting, comparisons } = data
  const rows = data.groups.filter(row => row.dimension === dimension)
  const next = setting.mode === 'adaptive' ? 'baseline' : 'adaptive'
  async function switchMode() {
    if (!window.confirm('整个项目（含所有迭代）将使用「' + modes[next] + '」。从下一次组装本机任务提示词起生效，已有任务记录和经验不变。')) return
    setBusy(true)
    setError('')
    try {
      changed(await request<StrategySetting>('/task-quality/strategy', 'PUT', { projectId, mode: next, revision: setting.revision }))
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  return <details className="quality-notes">
    <DisclosureSummary>策略效果与回退 · 项目当前使用{modes[setting.mode]}</DisclosureSummary>
    <div className="strategy-dashboard">
      <section className="strategy-section">
        <div className="strategy-mode-bar">
          <strong role="status">全项目 · {modes[setting.mode]}</strong>
          <button type="button" className="button compact strategy-mode-action" disabled={busy} onClick={() => void switchMode()}>
            {next === 'baseline'
              ? <><Undo2 size={14} aria-hidden="true" />回退到基础排序</>
              : <><RotateCcw size={14} aria-hidden="true" />恢复学习排序</>}
          </button>
        </div>
        <p>学习排序根据同类任务的历史读取和验收结果调整要素及经验优先级。基础排序保留显式反馈、适用条件与授权限制。</p>
        <ErrorLine text={error} />
      </section>
      <section className="strategy-section">
        <h4>首次验收趋势</h4>
        <div className="strategy-windows">
          {data.trend.map((window, i) => <div key={i}>
            <b>{i ? '此前' : '最近'} {window.chains} 条有验收的任务链</b>
            <div>首次通过 {rate(window.passed, window.first)}</div>
            <div>同类问题重复 {window.repeated} 条链 · 有明确原因 {window.classified} 条链</div>
          </div>)}
        </div>
        <p className="caption">按样本内原任务创建时间分组，每组最多 10 条链。组内同类型、同失败原因从第二条独立任务链起计为重复，每条链最多计一次。</p>
      </section>
      <section className="strategy-section">
        <h4>同一次任务的资料排序对比</h4>
        <p>{paired.attempts ? <>共 {paired.attempts} 次尝试，前五顺序或成员变化 {paired.changed} 次。读取过的 {paired.reads} 项资料中，
          基础排序前五命中 {paired.baseline} 项，学习排序命中 {paired.adaptive} 项。新增 {paired.gained} 项，失去 {paired.lost} 项。</>
          : '暂无可比记录。需要学习排序下超过五项候选、记录双份排序且有正文读取的新会话。'}</p>
      </section>
      <section className="strategy-section">
        <div className="strategy-section-head">
          <h4>按配置分组</h4>
          <div className="history-switch" role="group" aria-label="分组维度">
            {Object.entries(dimensions).map(([key, name]) =>
              <button key={key} type="button" className="button compact" aria-pressed={dimension === key}
                onClick={() => choose(key as StrategyRow['dimension'])}>{name}</button>)}
          </div>
        </div>
        {rows.length ? <div className="strategy-groups">{rows.map(row =>
          <div key={JSON.stringify([row.type, row.label])}>
            <strong>{label(row)}</strong>
            <small>{row.type ? taskTypeLabel(row.type) : '类型未记录'} · {row.chains} 条链 · {row.tasks} 次任务 · 首次通过 {rate(row.passed, row.first)} · 重试 {row.retries} 次</small>
          </div>)}</div> : <p>暂无可分组的执行记录。</p>}
        <p className="caption">排除指定验收项续改，缺失或混用的配置不归入对应组。不同组的任务难度和样本量可能不同，不能据此判断因果。</p>
        {!!comparisons.length && <details>
          <summary>离线回放中类型判断有变化的任务 · {comparisons.length}</summary>
          <div className="strategy-groups">{comparisons.map(item => <div key={item.id}>
            <a href={pageHash('runs', item.id)}>{item.title}</a>
            <small>{item.oldType ? taskTypeLabel(item.oldType) : '未推测'} → {item.newType ? taskTypeLabel(item.newType) : '未推测'}
              {item.expected && ' · 指定为' + taskTypeLabel(item.expected)}</small>
          </div>)}</div>
        </details>}
      </section>
    </div>
  </details>
}
