import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { CheckCircle2, FolderOpen } from 'lucide-react'
import type { Preferences } from '../../shared/preferences.ts'
import { request } from '../api.ts'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { ErrorLine, message, SectionHeading } from '../components/ui.tsx'
import { StorageManagement } from './StorageManagement.tsx'

export function StorageView({ preferences, onSave, taskRunning }: {
  preferences: Preferences; onSave: (preferences: Preferences) => void; taskRunning: boolean
}) {
  const [draft, setDraft] = useState(preferences.dataDirectory)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const changingDirectory = draft !== preferences.dataDirectory

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result = await request<Preferences>('/preferences', 'PUT', { ...preferences, dataDirectory: draft })
      setDraft(result.dataDirectory)
      onSave(result)
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <>
    <SectionHeading title={tr('common.storage')} description={tr('preferences.storagePageDescription')} />
    <form className="stack" onSubmit={submit}>
      <section className="panel"><div className="panel-header"><div><h2>{tr('preferences.dataStorage')}</h2><p>{tr('preferences.storesTasksLogsSettingsAndLocal')}</p></div></div>
        <div className="preference-fields">
          <div className="field"><label className="directory-label" htmlFor="data-directory">{tr('preferences.dataDirectory')}</label>
            <div className="directory-address storage-directory-address"><input id="data-directory" className="mono" readOnly value={draft} />
              <button type="button" className="button" disabled={busy} onClick={() => setPicking(true)}><FolderOpen size={15} />{tr('projects.browse')}</button>
              <button className={`button${changingDirectory ? ' primary' : ''}`} disabled={busy || !changingDirectory}>{busy ? changingDirectory ? tr('preferences.copyingData') : tr('preferences.saving') : tr('preferences.saveSettings')}</button>
            </div>
          </div>
          {changingDirectory && <p className="caption">{tr('preferences.savingCopiesExistingDataToThe')}</p>}
          <ErrorLine text={error} />
          {saved && <div className="preference-actions">
            <span className="preference-saved" role="status"><CheckCircle2 size={14} />{tr('common.saved')}</span>
          </div>}
        </div>
      </section>
    </form>
    <StorageManagement key={preferences.dataDirectory} dataDirectory={preferences.dataDirectory} disabled={busy} taskRunning={taskRunning} />
    {picking && <DirectoryPicker title={tr('preferences.chooseDataDirectory')} initial={draft} close={() => setPicking(false)} select={dataDirectory => { setDraft(dataDirectory); setSaved(false); setPicking(false) }} />}
  </>
}
