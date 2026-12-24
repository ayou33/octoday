import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { Catalog, ConfigKind, Engine, Entity, Project, Stage, TestCommand } from '../../shared/contracts.ts'
import { useConfigSave } from './ConfigConflict.tsx'
import { request } from '../api.ts'
import { ConfirmDialog, Dialog, EditForm, ErrorLine, message } from './ui.tsx'

export type Props = { catalog: Catalog; refresh: () => Promise<void> }
export const modes = { get agent() { return tr('components.agentDevelop') }, get plan() { return tr('components.planDesign') }, get ask() { return tr('components.askReadOnly') } }
export const blankProject: Project = { id: '', name: '', description: '', directory: '', testCommand: null, historyAccess: 'records', apiHistory: false }
export const blankEngine: Engine = { id: '', name: '', provider: 'cursor', executable: '', model: '', mode: 'agent' }
export const blankStage: Stage = { name: '', kind: 'agent', prompt: '', engineId: '', mode: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false }

export function projectNameFromDirectory(directory: string) {
  const folder = directory.split(/[\\/]+/).filter(Boolean).at(-1) ?? ''
  const words = folder.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').match(/[\p{L}\p{N}]+/gu) ?? []
  return words.map(word => {
    const lower = word.toLowerCase()
    const [first] = lower
    return first.toUpperCase() + lower.slice(first.length)
  }).join('').slice(0, 150)
}

export function filePickerStart(directory: string, file: string) {
  if (!file) return directory
  if (/^(?:[a-z]:[\\/]|[\\/])/i.test(file)) return file
  return `${directory.replace(/[\\/]$/, '')}/${file}`
}

export function commandOrNull(command: TestCommand | null) {
  if (!command?.program.trim()) {
    if (command?.args.some(arg => arg.trim())) throw new Error(tr('common.testProgramRequired'))
    return null
  }
  return { ...command, args: command.args.filter(arg => arg.length > 0) }
}

export function Editor<K extends ConfigKind>({ kind, value, close, refresh, title, children, prepare, wide, onSaved }: {
  kind: K; value: Entity<K>; close: () => void; refresh: () => Promise<void>; title: string; children: ReactNode; prepare?: () => Entity<K>; wide?: boolean; onSaved?: (item: Entity<K>) => void
}) {
  const [original] = useState(value)
  const { save, dialog } = useConfigSave()
  return <><Dialog title={title} onClose={close} wide={wide}>
    <EditForm onClose={close} onSubmit={async () => { const result = await save(kind, prepare?.() ?? value, original); await refresh(); onSaved?.(result); close() }}>{children}</EditForm>
  </Dialog>{dialog}</>
}

export function ItemActions({ onEdit, onDelete, name, deletePrompt, children, afterEdit }: {
  onEdit?: () => void; onDelete?: () => Promise<void>; name: string; deletePrompt?: string; children?: ReactNode; afterEdit?: ReactNode
}) {
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const prompt = deletePrompt ?? tr('common.confirmDeleteConfig', { name })
  return <div className="item-actions"><ErrorLine text={error} />
    {children}
    {onEdit && <button className="icon-button" type="button" aria-label={tr('common.edit', { name })} title={tr('tasks.edit')} onClick={onEdit}><Pencil size={15} /></button>}
    {afterEdit}
    {onDelete && <button className="icon-button danger-icon" type="button" aria-label={tr('common.delete', { name })} title={tr('tasks.delete')} onClick={() => setConfirming(true)}><Trash2 size={15} /></button>}
    {onDelete && confirming && <ConfirmDialog title={prompt} confirmLabel={tr('common.deleteAction')} onClose={() => setConfirming(false)}
      onConfirm={() => { setConfirming(false); void onDelete().catch(error => setError(message(error))) }} />}
  </div>
}

export async function remove(kind: ConfigKind, id: string, refresh: Props['refresh']) {
  await request(`/config/${kind}/${encodeURIComponent(id)}`, 'DELETE')
  await refresh()
}
