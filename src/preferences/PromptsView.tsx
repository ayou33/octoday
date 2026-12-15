import { useState } from 'react'
import type { FormEvent } from 'react'
import { CheckCircle2 } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { defaultPromptOptimizer } from '../../shared/prompt-optimizer.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { PromptTemplates } from './PromptTemplates.tsx'
import { Check, ErrorLine, ExecutorOptions, Field, hasExecutor, message, SectionHeading } from '../components/ui.tsx'

export function PromptsView({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  return <>
    <SectionHeading title="提示词" description="管理提示词模板和提示词优化执行器。" />
    <PromptTemplates catalog={catalog} />
    <OptimizerPreferences catalog={catalog} refresh={refresh} />
  </>
}

function OptimizerPreferences({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  const [draft, setDraft] = useState(catalog.promptOptimizer ?? defaultPromptOptimizer)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const executorId = hasExecutor(catalog, draft.executorId, 'optimization') ? draft.executorId : ''
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      setDraft(await request<PromptOptimizerSettings>('/prompt-optimizer', 'PUT', { enabled: draft.enabled, executorId }))
      await refresh()
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <form className="panel" onSubmit={save} onChange={() => setSaved(false)}>
    <div className="panel-header"><div><h2>提示词优化</h2><p>为新任务目标和 Agent 提示词选择生成优化建议的执行器。</p></div></div>
    <div className="preference-fields">
      <fieldset disabled={busy} className="optimizer-fields">
        <Check checked={draft.enabled} onChange={enabled => setDraft({ ...draft, enabled })}>启用提示词优化</Check>
        {draft.enabled && <Field label="优化执行器" detail="执行器的模型和密钥在「引擎与 API」中管理。">
          <select required value={executorId} onChange={event => setDraft({ ...draft, executorId: event.target.value })}>
            <option value="">选择执行器</option><ExecutorOptions catalog={catalog} purpose="optimization" />
          </select>
        </Field>}
      </fieldset>
      <ErrorLine text={error} />
      <div className="preference-actions">
        {saved && <span className="preference-saved" role="status"><CheckCircle2 size={16} />提示词优化已保存</span>}
        <button className="button primary" disabled={busy || (draft.enabled && !executorId)}>{busy ? '正在保存…' : '保存提示词配置'}</button>
      </div>
    </div>
  </form>
}
