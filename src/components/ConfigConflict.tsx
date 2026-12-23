import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { ConfigChanged, saveConfig } from '../api.ts'
import { mergeConfig } from '../config-merge.ts'
import type { Conflict } from '../config-merge.ts'
import type { ConfigKind, Entity } from '../../shared/contracts.ts'
import { Dialog } from './ui.tsx'

const names: Record<string, string> = {
  get historyAccess() { return tr('projects.historyAccess') }, get apiHistory() { return tr('projects.apiHistory') },
  get name() { return tr('components.name') }, get directory() { return tr('components.projectDirectory') }, get description() { return tr('projects.resourceDescription') }, get context() { return tr('projects.projectContext') }, get schedule() { return tr('components.iterationSchedule') },
  get icon() { return tr('projects.projectIcon') }, get apiFiles() { return tr('components.apiFileAccess') }, get testCommand() { return tr('projects.testCommand') }, get stages() { return tr('components.pipelineStages') }, get value() { return tr('components.resourceContent') }, get prompt() { return tr('components.instructions') },
  get category() { return tr('projects.resourceType') }, get kind() { return tr('components.source') }, get accountId() { return tr('components.account') }, get apiShare() { return tr('components.sharingScope') }, get fetch() { return tr('components.readMode') },
  get startDate() { return tr('components.startDate') }, get endDate() { return tr('components.endDate') }, get status() { return tr('components.status') }, get notes() { return tr('components.notes') }, get postponementNote() { return tr('components.delayReason') },
}
function display(value: unknown) {
  return value == null || value === '' ? tr('components.empty') : typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

export function useConfigSave() {
  const [pending, setPending] = useState<{ conflict: Conflict; resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  async function save<K extends ConfigKind>(kind: K, value: Entity<K>, original: Entity<K>): Promise<Entity<K>> {
    if (!value.id) return saveConfig(kind, value)
    let base = original
    let draft = value
    for (let attempt = 0; attempt < 4; attempt++) {
      try { return await saveConfig(kind, draft, base) }
      catch (error) {
        if (!(error instanceof ConfigChanged)) throw error
        const input = { ...draft }
        if ('agentGuide' in base && !('agentGuide' in draft && draft.agentGuide !== undefined)) Object.assign(input, { agentGuide: base.agentGuide })
        const { merged, conflicts } = mergeConfig(base, input, error.current)
        if (kind === 'projects' || kind === 'iterations') delete merged.agentGuide
        for (const conflict of conflicts) {
          merged[conflict.key] = await new Promise((resolve, reject) => setPending({ conflict, resolve, reject }))
        }
        base = error.current as Entity<K>
        draft = merged as Entity<K>
      }
    }
    throw new Error(tr('components.contentIsStillChangingTrySaving'))
  }
  function cancel() {
    pending?.reject(new Error(tr('components.mergeCanceledYourInputHasBeen')))
    setPending(undefined)
  }
  const dialog = pending && <Dialog title={tr('components.conflictTitle', { name: names[pending.conflict.key] ?? pending.conflict.key })} onClose={cancel} wide>
    <div className="config-conflict">
      {(['mine', 'current'] as const).map(side => <section key={side}>
        <h3>{side === 'mine' ? tr('components.yourInput') : tr('components.latestVersion')}</h3>
        <pre>{display(pending.conflict[side])}</pre>
        <button type="button" className="button" onClick={() => { pending.resolve(pending.conflict[side]); setPending(undefined) }}>
          {side === 'mine' ? tr('components.useYourInput') : tr('components.useLatest')}
        </button>
      </section>)}
    </div>
    <button type="button" className="button" onClick={cancel}>{tr('components.cancelSave')}</button>
  </Dialog>
  return { save, dialog }
}
