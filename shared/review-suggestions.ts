import { maxReviewItems, maxReviewRequirement } from './task-review.ts'
import type { Dispatch } from './contracts.ts'

const checks: [RegExp, string][] = [
  [/余额|积分|奖励|结算/, '核对结算后的显示值与实际返回结果，检查相关入口是否同步。'],
  [/请求|提交|领取|支付|抽奖/, '核对重复操作和请求失败后的状态恢复，检查是否出现重复提交。'],
  [/接口|列表|分页|加载/, '核对加载、空数据、失败和重试时的界面与数据。'],
  [/设计稿|figma|还原|对齐|间距|样式/i, '在目标尺寸和状态下对照实际截图与设计资料，检查布局、间距和层级。'],
  [/动画|动效|闪烁|过渡/, '检查实际渲染中开始、过渡和结束的画面，以及快速重复触发时的表现。'],
  [/修复|故障|报错|异常|bug/i, '按原复现步骤验证问题，并检查相关正常流程。'],
  [/保存|持久化|编辑/, '重新打开后核对保存结果，检查取消和保存失败是否保留原有数据。'],
]

export function reviewSuggestions(goal: string, details: Dispatch['details'], existing: { text: string }[]) {
  const seen = new Set(existing.map(item => item.text.trim()))
  const candidates: { source: '原文' | '建议'; text: string }[] = []
  function add(source: '原文' | '建议', text: string) {
    if (!text || text.length > maxReviewRequirement || seen.has(text)) return
    seen.add(text)
    candidates.push({ source, text })
  }
  for (const block of [details?.output, details?.requirements, goal]) {
    for (const line of (block ?? '').split(/[\n。；]+|，(?=(?:支持|必须|禁止|不得|需要|允许|不能))/)) {
      const text = line.trim().replace(/^(?:[-*]\s+|\d+[.、]\s*)(?:\[[ xX]\]\s*)?/, '').trim()
      if (text.length < 2 || /[?？]$|^https?:\/\/|^\x60{3}/.test(text)) continue
      add('原文', text)
      if (candidates.length >= maxReviewItems) break
    }
    if (candidates.length >= maxReviewItems) break
  }
  const context = [goal, details?.requirements, details?.output].join('\n')
  if (!/只(?:分析|评估|看|读)|先.{0,6}(?:方案|确认|报告)|不要修改/.test(context)) {
    for (const [pattern, check] of checks) if (pattern.test(context)) add('建议', check)
  }
  return candidates
}
