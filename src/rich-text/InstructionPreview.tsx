import { useMemo } from 'react'
import { parseInstructionCommands, resolveInstruction, snapshotInstructions } from '../../shared/instructions.ts'
import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill, skillPathUnavailableNote } from '../../shared/skills.ts'

export function InstructionPreview({ text, instructions, projectId, className }: {
  text: string
  instructions: readonly InstructionChoice[]
  projectId?: string
  className?: string
}) {
  const snapshot = useMemo(() => snapshotInstructions(text, instructions, projectId), [text, instructions, projectId])
  const unknown = useMemo(() => {
    const found = new Map<string, string>()
    for (const command of parseInstructionCommands(text)) {
      if (!resolveInstruction(command.name, instructions, projectId)) found.set(command.name, `/${command.name}`)
    }
    return [...found.values()]
  }, [text, instructions, projectId])
  if (!snapshot.instructions.length && !unknown.length) return null
  return <details className={`instruction-preview${className ? ' ' + className : ''}`}>
    <summary>将展开为…{snapshot.instructions.length ? ` · ${snapshot.instructions.length} 条指令` : ''}</summary>
    <div className="instruction-preview-body">
      {!!snapshot.instructions.length && <ul className="instruction-preview-list">
        {snapshot.instructions.map((item, index) => <li key={`${item.start}-${item.name}-${index}`}>
          <div className="instruction-preview-heading">
            <strong>{item.source === 'skill' ? `技能 ${item.name}` : `/${item.name}`}</strong>
            {item.source === 'skill' && item.title && item.title !== item.name && <span>{item.title}</span>}
          </div>
          {item.args && <span className="instruction-preview-args">参数：{item.args}</span>}
          <pre className="instruction-preview-body-text">{item.body || (item.source === 'skill' ? '未提供说明' : '')}</pre>
          {item.source === 'skill' && <>
            <span className="instruction-preview-args">源路径：{item.path}</span>
            {item.truncated && <p className="instruction-preview-hint">说明超长，已截断。</p>}
            {item.pathReadable !== true && <p className="instruction-preview-hint">{skillPathUnavailableNote}</p>}
          </>}
        </li>)}
      </ul>}
      {!!snapshot.instructions.length && <div className="instruction-preview-final">
        <span>最终注入正文</span>
        <pre>{snapshot.injected}</pre>
      </div>}
      {!!unknown.length && <p className="instruction-preview-hint">未注册的 {unknown.join('、')} 将按普通文本发送。</p>}
    </div>
  </details>
}
