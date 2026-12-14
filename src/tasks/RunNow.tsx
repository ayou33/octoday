import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Play } from 'lucide-react'
import { executionStatusLabels, terminalStatuses } from '../../shared/contracts.ts'
import type { ParallelCheck, Run, RunSummary } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Dialog, ErrorLine, message } from '../components/ui.tsx'

export function ExecutionBadge({ run }: { run: Pick<Run, 'readOnly' | 'forcedParallel'> }) {
  if (run.readOnly) return <span className="chip read-only-task">只读</span>
  return run.forcedParallel ? <span className="chip warn">手动并行</span> : null
}

export function RunNow({ run, disabled, onStart, onError }: {
  run: Pick<RunSummary, 'id' | 'title'>; disabled: boolean; onStart: (updated: Run) => void; onError: (error: string) => void
}) {
  const [check, setCheck] = useState<ParallelCheck>()
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const close = () => { if (!busy) setCheck(undefined) }

  async function start(confirmation?: string) {
    setBusy(true)
    onError('')
    try {
      const result = await request<ParallelCheck & { run?: Run }>(`/runs/${encodeURIComponent(run.id)}/run-now`, 'POST', { confirmation })
      if (result.run) {
        setCheck(undefined)
        onStart(result.run)
      } else {
        setChanged(!!confirmation)
        setCheck(result)
      }
    } catch (error) {
      setCheck(undefined)
      onError(message(error))
    } finally { setBusy(false) }
  }

  return <>
    <button type="button" className="button compact primary" disabled={busy || disabled}
      onClick={() => void start()}><Play size={14} />立即执行</button>
    {check && createPortal(<Dialog title="确认并行执行？" onClose={close}>
      <div className="dialog-body parallel-confirmation">
        <ErrorLine text={changed ? '任务或冲突列表已变化，请重新确认。' : ''} />
        <p>「{run.title}」与以下任务使用相同或重叠的工作目录。</p>
        <ul>{check.conflicts.map(item => <li key={item.id}>{item.title} · {terminalStatuses.has(item.status)
          ? '正在收尾' : executionStatusLabels[item.status]}</li>)}</ul>
        <p>并行修改可能覆盖文件，影响测试结果和文件变更记录。请确认可以承担这些风险。本次确认仅对这次执行有效。</p>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="button primary" disabled={busy || disabled}
          onClick={() => void start(check.confirmation)}>仍然并行执行</button>
      </div>
    </Dialog>, document.body)}
  </>
}
