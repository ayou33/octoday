import { Select } from '../components/Select.tsx'
import { categoryLabels, factDescriptions, elementTypeHints, categoryGroups, factLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { FolderOpen, KeyRound } from 'lucide-react'
import type { Catalog, Project, Resource } from '../../shared/contracts.ts'
import { elementTypeGroups } from '../../shared/context.ts'
import { indexLine, resourceIndex } from '../../shared/resource-index.ts'
import { factStatuses, retired } from '../../shared/facts.ts'
import { Editor, filePickerStart } from '../components/config.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { blankAccount, httpOrigin, ResourceAccountEditor } from '../config/ResourceAccountEditor.tsx'
import { Check, Field } from '../components/ui.tsx'
import { ResourceFields } from './ResourceOrganization.tsx'

const resourceKinds = { url: 'URL', get file() { return tr('projects.localPath') }, get text() { return tr('projects.text') } }
const builtInCategories = new Set(elementTypeGroups.flatMap(group => group.types))
const combinedCategories = new Set(['模板（参考）', '模板(参考)'])

export function ResourceEditor({ value, project, resources, catalog, refresh, close, onSaved }: {
  value: Resource; project: Project; resources: Resource[]; catalog: Catalog; refresh: () => Promise<void>
  close: () => void; onSaved?: (resource: Resource) => void
}) {
  const [item, setItem] = useState(value)
  const [pickingPath, setPickingPath] = useState(false)
  const [customCategory, setCustomCategory] = useState(false)
  const [resourceAccount, setResourceAccount] = useState<typeof blankAccount | null>(null)
  const customCategories = [...new Set(catalog.resources.map(resource => resource.category))]
    .filter(category => !builtInCategories.has(category) && !combinedCategories.has(category))
  return <>
    <Editor kind="resources" value={item} close={close} refresh={refresh}
      title={item.id ? tr('projects.editResource') : tr('projects.addResource')} onSaved={onSaved} prepare={() => {
        if (item.kind === 'file' && !item.value) throw new Error(tr('projects.chooseALocalFileOrFolder'))
        const tags = [...new Set(item.tags?.map(tag => tag.trim()).filter(Boolean))]
        return { ...item, tags: tags.length ? tags : undefined, module: item.module?.trim() || undefined,
          factKey: item.factKey?.trim() || undefined, relatedIds: item.relatedIds?.length ? item.relatedIds : undefined }
      }}>
      <div className="composer-layout">
        <div className="composer-main">
          <Field label={tr('projects.resourceName')}><input required value={item.name} onChange={event => setItem({ ...item, name: event.target.value })} /></Field>
          <div className="form-columns"><Field label={tr('projects.resourceType')} detail={!customCategory && Object.hasOwn(elementTypeHints, item.category) ? elementTypeHints[item.category] ?? '' : undefined}><Select value={customCategory ? '' : item.category} onChange={event => {
            setCustomCategory(!event.target.value)
            setItem({ ...item, category: event.target.value })
          }}>
            {elementTypeGroups.map((group, index) => <optgroup key={group.label} label={tr(categoryGroups[index])}>
              {group.types.map(value => <option key={value} value={value}>{categoryLabels[value]}</option>)}</optgroup>)}
            {combinedCategories.has(item.category) && <option value={item.category}>{item.category} {tr('projects.originalType')}</option>}
            {customCategories.length > 0 && <optgroup label={tr('projects.addedTypes')}>{customCategories.map(value => <option key={value} value={value}>{value}</option>)}</optgroup>}
            <option value="">{tr('projects.customType')}</option>
          </Select></Field>
            <Field label={tr('projects.source')}><Select value={item.kind} onChange={event => setItem({ ...item, kind: event.target.value as Resource['kind'], factStatus: undefined, factKey: undefined, replacesId: undefined, fetch: false, accountId: '', value: '' })}>
              {Object.entries(resourceKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select></Field></div>
          {customCategory && <Field label={tr('projects.customResourceType')}><input required maxLength={150} value={item.category} onChange={event => setItem({ ...item, category: event.target.value })} /></Field>}
          {item.kind === 'file' ? <div className="field"><label className="directory-label" htmlFor="resource-path">{tr('projects.localPath')}</label>
            <div className="directory-address"><input id="resource-path" className="mono" readOnly value={item.value} placeholder={tr('projects.chooseAFileOrFolder')} />
              <button type="button" className="button" onClick={() => setPickingPath(true)}><FolderOpen size={15} />{tr('projects.browsePath')}</button></div>
          </div> : <Field label={resourceKinds[item.kind]}>
            {item.kind === 'text' ? <textarea required rows={4} value={item.value} onChange={event => setItem({ ...item, value: event.target.value })} /> :
              <input required className="mono" type="url" placeholder="https://…" value={item.value} onChange={event => setItem({ ...item, value: event.target.value })} />}
          </Field>}
          {item.kind === 'text' && item.value.trim() && <details className="optional-fields">
            <summary>{tr('projects.sourceIndexAutomatic')}</summary>
            <p className="caption">{tr('projects.upTo12EntriesExtractedFrom')}</p>
            {resourceIndex(item.value).slice(0, 12).map(entry => <p key={entry.line}>{indexLine(entry)}</p>)}
          </details>}
          {item.kind === 'url' && <Check checked={item.fetch} onChange={fetch => setItem({ ...item, fetch })}
            detail={tr('projects.onlyTheLinkIsIncludedBy')}>{item.accountId ? tr('projects.authenticatedRead') : tr('projects.readContentAtTaskStart')}</Check>}
          {item.fetch && <>
            <Field label={tr('projects.httpAccount')}><Select value={item.accountId} onChange={event => setItem({ ...item, accountId: event.target.value })}>
              <option value="">{tr('projects.noAccountRequired')}</option>{catalog.accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.origin}</option>)}
            </Select></Field>
            <button type="button" className="button" disabled={!httpOrigin(item.value)} onClick={() => setResourceAccount({ ...blankAccount,
              origin: httpOrigin(item.value), webLogin: { login: '', submit: '', target: item.value, marker: '' }, type: 'basic', credentialSource: 'saved' })}><KeyRound size={15} />{tr('projects.saveLoginDetailsForThisResource')}</button>
          </>}
          <Field label={item.factStatus ? tr('projects.sourceAndScope') : tr('projects.resourceDescription')} detail={item.factStatus ? tr('projects.factSourceHint') : tr('projects.optionalTellTheAgentWhatTo')}><textarea rows={3} value={item.prompt} onChange={event => setItem({ ...item, prompt: event.target.value })} /></Field>
        </div>
        <div className="composer-options">
          {!retired(item) && <Check checked={!!item.critical} onChange={value => setItem({ ...item, critical: value || undefined })}
            detail={tr('projects.checkTheExecutionRecordToSee')}>{tr('projects.keyResource')}</Check>}
          {item.kind === 'text' && <Field label={tr('projects.requirementStatus')} detail={factDescriptions[item.factStatus ?? 'ordinary']}>
            <Select value={item.factStatus ?? ''} onChange={event => setItem({ ...item,
              replacesId: event.target.value === 'confirmed' ? item.replacesId : undefined,
              factKey: event.target.value ? item.factKey : undefined,
              factStatus: (event.target.value || undefined) as Resource['factStatus'] })}>
              <option value="">{tr('projects.standardResource')}</option>
              {factStatuses.map(status => <option key={status} value={status}>{factLabels[status]}</option>)}
            </Select>
          </Field>}
          <ResourceFields item={item} resources={resources} change={setItem} />
          <Field label={tr('projects.apiDelivery')} detail={tr('projects.filesAreReadOnDemandOnly')}>
            <Select value={item.apiShare ?? 'auto'} onChange={event => setItem({ ...item,
              apiShare: event.target.value as Resource['apiShare'] })}>
              <option value="auto">{tr('projects.automaticBySource')}</option><option value="on-demand">{tr('projects.onDemandOnly')}</option><option value="excluded">{tr('projects.excludeSensitiveResource')}</option>
            </Select>
          </Field>
        </div>
      </div>
    </Editor>
    {pickingPath && project && item.kind === 'file' && item.projectId === project.id && <DirectoryPicker
      fileMode allowFolder title={tr('projects.chooseResourcePath')} projectDirectory={project.directory}
      initial={filePickerStart(project.directory, item.value)} close={() => setPickingPath(false)} select={value => {
        setItem(current => ({ ...current, value }))
        setPickingPath(false)
      }} />}
    {resourceAccount && <ResourceAccountEditor account={resourceAccount} close={() => setResourceAccount(null)} lockOrigin onSaved={async account => {
      await refresh()
      setItem(current => ({ ...current, accountId: account.id }))
    }} />}
  </>
}
