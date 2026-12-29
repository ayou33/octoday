export const workspaceTopics = ['catalog', 'preferences', 'runs', 'plans', 'experiences', 'attention', 'executionReviews'] as const
export type WorkspaceTopic = typeof workspaceTopics[number]
