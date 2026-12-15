import { useState } from 'react'
import { ConfigChanged, saveConfig } from '../api.ts'
import { mergeConfig } from '../config-merge.ts'
import type { Conflict } from '../config-merge.ts'
import type { ConfigKind, Entity } from '../../shared/contracts.ts'
import { Dialog } from './ui.tsx'

const names: Record<string, string> = {
  name: '名称', directory: '项目目录', description: '说明', context: '项目背景', schedule: '迭代排期',
  icon: '项目图标', apiFiles: 'API 文件权限', testCommand: '测试命令', stages: '流水线阶段', value: '要素内容', prompt: '使用说明',
  category: '要素类型', kind: '来源', accountId: '账户', apiShare: '共享范围', fetch: '读取方式',
  startDate: '开始日期', endDate: '结束日期', status: '状态', notes: '备注', postponementNote: '延期说明',
}
function display(value: unknown) {
  return value == null || value === '' ? '（空）' : typeof value === 'string' ? value : JSON.stringify(value, null, 2)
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
    throw new Error('内容仍在变化，请稍后重新保存')
  }
  function cancel() {
    pending?.reject(new Error('已取消合并，输入内容已保留'))
    setPending(undefined)
  }
  const dialog = pending && <Dialog title={`「${names[pending.conflict.key] ?? pending.conflict.key}」已在别处修改`} onClose={cancel} wide>
    <div className="config-conflict">
      {(['mine', 'current'] as const).map(side => <section key={side}>
        <h3>{side === 'mine' ? '本次输入' : '最新保存'}</h3>
        <pre>{display(pending.conflict[side])}</pre>
        <button type="button" className="button" onClick={() => { pending.resolve(pending.conflict[side]); setPending(undefined) }}>
          {side === 'mine' ? '使用本次输入' : '使用最新保存'}
        </button>
      </section>)}
    </div>
    <button type="button" className="button" onClick={cancel}>取消保存</button>
  </Dialog>
  return { save, dialog }
}
