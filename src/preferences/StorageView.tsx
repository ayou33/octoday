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
    <SectionHeading title="存储" description="管理数据保存位置、备份恢复和存储占用。" />
    <form className="stack" onSubmit={submit}>
      <section className="panel"><div className="panel-header"><div><h2>数据存储</h2><p>任务记录、日志、配置和本机账户保存在这里。</p></div></div>
        <div className="preference-fields">
          <div className="field"><label className="directory-label" htmlFor="data-directory">数据目录</label>
            <div className="directory-address"><input id="data-directory" className="mono" readOnly value={draft} />
              <button type="button" className="button" disabled={busy} onClick={() => setPicking(true)}><FolderOpen size={16} />选择目录</button></div>
          </div>
          {changingDirectory && <p className="caption">保存时会复制现有数据并启用新目录。旧目录保留备份。</p>}
          <ErrorLine text={error} />
          <div className="preference-actions">
            {saved && <span className="preference-saved" role="status"><CheckCircle2 size={16} />已保存</span>}
            <button className="button primary" disabled={busy}>{busy ? changingDirectory ? '正在复制数据…' : '正在保存…' : '保存配置'}</button>
          </div>
        </div>
      </section>
    </form>
    <StorageManagement key={preferences.dataDirectory} disabled={busy} taskRunning={taskRunning} />
    {picking && <DirectoryPicker title="选择数据目录" initial={draft} close={() => setPicking(false)} select={dataDirectory => { setDraft(dataDirectory); setSaved(false); setPicking(false) }} />}
  </>
}
