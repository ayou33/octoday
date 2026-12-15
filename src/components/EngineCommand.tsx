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
    <CopyButton className="button compact" label="复制命令" text={text} onStart={() => setCopyError('')}
      onError={() => setCopyError('请选择命令文本复制')} />
    {copyError && <span className="caption" role="status">{copyError}</span>}
  </div>
}
