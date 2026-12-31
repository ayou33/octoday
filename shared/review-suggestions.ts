import { maxReviewItems, maxReviewRequirement } from './task-review.ts'
import type { Dispatch } from './contracts.ts'

const checks = [
  [/余额|积分|奖励|结算|\b(?:balance|reward)\b/i, 'checkBalance', '核对结算后的显示值与实际返回结果，检查相关入口是否同步。'],
  [/请求|提交|领取|支付|抽奖|\b(?:request|payment)\b/i, 'checkRepeated', '核对重复操作和请求失败后的状态恢复，检查是否出现重复提交。'],
  [/接口|列表|分页|加载|\b(?:loading|pagination)\b/i, 'checkLoading', '核对加载、空数据、失败和重试时的界面与数据。'],
  [/设计稿|figma|还原|对齐|间距|样式|\b(?:layout|spacing)\b/i, 'checkDesign', '在目标尺寸和状态下对照实际截图与设计资料，检查布局、间距和层级。'],
  [/动画|动效|闪烁|过渡|\b(?:animation)\b/i, 'checkMotion', '检查实际渲染中开始、过渡和结束的画面，以及快速重复触发时的表现。'],
  [/修复|故障|报错|异常|bug|\b(?:regression)\b/i, 'checkBug', '按原复现步骤验证问题，并检查相关正常流程。'],
  [/保存|持久化|编辑|\b(?:save|storage)\b/i, 'checkStorage', '重新打开后核对保存结果，检查取消和保存失败是否保留原有数据。'],
] as const

export function reviewSuggestions(goal: string, details: Dispatch['details'], existing: { text: string }[],
  translate?: (key: typeof checks[number][1]) => string) {
  const seen = new Set(existing.map(item => item.text.trim()))
  const candidates: { source: '原文' | '建议'; text: string }[] = []
  function add(source: '原文' | '建议', text: string) {
    if (!text || text.length > maxReviewRequirement || seen.has(text)) return
    seen.add(text)
    candidates.push({ source, text })
  }
  const explicit = /^(?:并且|并|且|还需|务必|请)?(?:保留|保持|不要|不得|不能|不应|禁止|不影响|避免|仅限|只允许|支持|必须|需要|允许|兼容|提供|输出|提交|交付|给出|验证|检查|运行|执行|完成后|确保|验收|preserve\b|keep\b|do not\b|must\b|run\b|verify\b|provide\b)/i
  const lines = [details?.output, details?.requirements, goal]
  for (const block of lines) {
    for (const line of (block ?? '').split(/[\n。；;]+|(?<=\.)\s+/)) {
      const value = line.trim().replace(/^(?:[-*]\s+|\d+[.、]\s*)(?:\[[ xX]\]\s*)?/, '').trim()
      if (value.length < 2 || /[?？]$|^https?:\/\/|^\x60{3}/.test(value)) continue
      const parts: string[] = []
      for (const fragment of value.split(/(?<=[，,])/)) {
        if (!parts.length || explicit.test(fragment.trim())) parts.push(fragment)
        else parts[parts.length - 1] += fragment
      }
      for (const part of parts) {
        const text = part.trim().replace(/[，,]$/, '')
        if (text.length < 2 || (block === goal && !explicit.test(text) &&
          !/不得|不能|不影响|不修改|必须|应当|需要|不超过|低于|高于|至少|以内|must\b|should\b/i.test(text))) continue
        add('原文', text)
        if (candidates.length >= maxReviewItems) break
      }
      if (candidates.length >= maxReviewItems) break
    }
    if (candidates.length >= maxReviewItems) break
  }
  const context = [goal, details?.requirements, details?.output].join('\n')
  if (!/只(?:分析|评估|看|读)|先.{0,6}(?:方案|确认|报告)|不要修改|read.only|analysis only|do not modify/i.test(context)) {
    for (const [pattern, key, check] of checks) if (pattern.test(context) && candidates.length < maxReviewItems) add('建议', translate?.(key) ?? check)
  }
  return candidates
}
