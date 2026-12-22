import type { RunStatus } from './contracts.ts'

// Require an explicit request rejection and a policy reason in a short standalone notice.
export function isPolicyBlock(output?: string): boolean {
  if (!output || output.length > 2048) return false
  const text = output.trim().replace(/^#{1,6} +/, '').replace(/\*\*/g, '')
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, '$1')
  if (/\x60|^\s*(?:>|[-*] |#)/m.test(text)) return false
  const notice = text.replace(/\s+/g, ' ').replace(/^(?:error|错误)\s*[:：]\s*/i, '')
  // Allow a heading, explanation and retry guidance, but not an analysis after the notice.
  if (/[.!?]\s+(?!(?:we |this (?:request|prompt|response) |your (?:request|prompt|response) |please |try |for more |learn more ))|[。！？]\s*(?!\s|$|请|该请求|本次请求|由于)/i.test(notice)) return false
  if (/^(?:(?:this |your |the )?(?:request|prompt|response|message) (?:(?:was|is|has been) )?(?:blocked|filtered|rejected|denied)\b|we (?:are unable to|cannot) (?:complete|process) (?:this|your) request\b)/i.test(notice)) {
    return /\b(?:(?:usage|content|safety|security|acceptable use) polic(?:y|ies)|(?:content|safety) filter(?:s|ing)?|safety guidelines|policy violation|content restrictions)\b/i.test(notice)
      && !/\b(?:resolved|fixed|for example|debug|workaround|now succeeds)\b/i.test(notice)
  }
  return /^(?:由于|因|(?:本次|该|此|你的|您的)?(?:请求|提示词|消息|回复)(?:已|被|遭|因|触发))/.test(notice)
    && /(?:内容|使用|安全)(?:策略|政策|过滤器?|限制|规范)/.test(notice)
    && /(?:请求|提示词|消息|回复).{0,48}(?:拦截|阻止|拒绝|屏蔽|过滤)|无法(?:完成|处理)(?:本次|该|此|你的|您的)?请求/.test(notice)
    && !/已(?:解决|修复|恢复)|示例|排查/.test(notice)
}

// 只采信最终回复开头的明确结论，避免命中日志、条件说明或引用的历史问题。
export function resultBlocker(status: RunStatus, output?: string) {
  if (status !== 'succeeded' || !output) return
  if (isPolicyBlock(output)) return output.trim().slice(0, 180)
  const opening = output.slice(0, 1000).trim().replace(/^#{1,6}\s+/, '').replace(/\*\*|__|\x60/g, '')
    .replace(/^(?:执行结果|任务结果|结果|结论|状态)\s*[：:]?\s*/, '')
  const line = opening.split(/\r?\n/, 1)[0].trim()
  if (/^阻塞原因\s*[：:]?\s*(?:无|没有|暂无|无阻塞|none)(?:[。.]|$)/i.test(line)) return
  if (/(?:已(?:经)?(?:恢复|解除|解决|完成|继续)|现已|随后|最终完成)/.test(line)) return
  if (/^(?:(?:本次|当前|本轮)?(?:任务|执行|实施|工作)(?:已|被|暂时)?(?:暂停|受阻|阻塞|中止|无法继续|未能完成|未完成)|无法继续(?:执行|实施|推进|完成任务)|阻塞原因|Task (?:paused|blocked|aborted)|Blocked)(?=$|[：:，,。.!！\s（(—-])/i.test(line)) {
    return line.slice(0, 180)
  }
}
