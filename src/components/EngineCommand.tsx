import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { CopyButton } from './CopyButton.tsx'

export function EngineCommand({ label, command, executable, codexHome }: {
  label: string; command: string; executable?: string | null; codexHome?: string
}) {
  const [copyError, setCopyError] = useState('')
  const args = command.slice(command.indexOf(' '))
  const powershell = /^[a-z]:[\\/]|^\\\\/i.test(executable ?? codexHome ?? '')
  const quote = (value: string) => "'" + value.replaceAll("'", powershell ? "''" : "'\\''") + "'"
  const invoke = executable ? (powershell ? '& ' : '') + quote(executable) + args : command
  const profile = codexHome ? (powershell ? '$env:CODEX_HOME = ' + quote(codexHome) + '\n' : 'CODEX_HOME=' + quote(codexHome) + ' ') : ''
  const text = profile + invoke

  return <div className="engine-command"><span>{label}</span><code>{text}</code>
    <CopyButton className="button compact" label={tr('components.copyCommand')} text={text} onStart={() => setCopyError('')}
      onError={() => setCopyError(tr('components.selectTheCommandToCopyIt'))} />
    {copyError && <span className="caption" role="status">{copyError}</span>}
  </div>
}
