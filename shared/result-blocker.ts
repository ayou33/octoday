import type { RunStatus } from './contracts.ts'

// 只采信最终回复开头的明确结论，避免命中日志、条件说明或引用的历史问题。
export function resultBlocker(status: RunStatus, output?: string) {
  if (status !== 'succeeded' || !output) return
  const opening = output.slice(0, 1000).trim().replace(/^#{1,6}\s+/, '').replace(/\*\*|__|\x60/g, '')
    .replace(/^(?:执行结果|任务结果|结果|结论|状态)\s*[：:]?\s*/, '')
  const line = opening.split(/\r?\n/, 1)[0].trim()
  if (/^阻塞原因\s*[：:]?\s*(?:无|没有|暂无|无阻塞|none)(?:[。.]|$)/i.test(line)) return
  if (/(?:已(?:经)?(?:恢复|解除|解决|完成|继续)|现已|随后|最终完成)/.test(line)) return
  if (/^(?:(?:本次|当前|本轮)?(?:任务|执行|实施|工作)(?:已|被|暂时)?(?:暂停|受阻|阻塞|中止|无法继续|未能完成|未完成)|无法继续(?:执行|实施|推进|完成任务)|阻塞原因|Task (?:paused|blocked|aborted)|Blocked)(?=$|[：:，,。.!！\s（(—-])/i.test(line)) {
    return line.slice(0, 180)
  }
}
