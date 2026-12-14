export type TrailItem = {
  runId: string
  label: '任务目标' | '用户约束' | '用户补充' | '用户决定' | 'Agent 报告' | 'Agent 记录的约束' | '待核对' | 'Agent 自报验证' | '测试结果' | '人工验收' | '关联文件'
  text: string
}

export type TaskTrail = { items: TrailItem[]; truncated: boolean }
