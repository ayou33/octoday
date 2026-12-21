export type WorkspaceToolCall =
  | { name: 'get_workspace_context'; arguments: { workspace?: string } }
  | { name: 'list_workspace_elements'; arguments: { workspace?: string; query?: string } }
  | { name: 'read_workspace_element'; arguments: { workspace?: string; id: string; page?: number } }
  | { name: 'list_workspace_tasks'; arguments: { workspace?: string; query?: string; limit?: number } }
  | { name: 'read_workspace_task'; arguments: { workspace?: string; id: string } }

export const workspaceTools = {
  context: { name: 'get_workspace_context', arguments: { workspace: '/work/project' } },
  elements: { name: 'list_workspace_elements', arguments: { query: 'API' } },
  element: { name: 'read_workspace_element', arguments: { id: '<element-id>', page: 1 } },
  tasks: { name: 'list_workspace_tasks', arguments: { query: 'UI', limit: 5 } },
  task: { name: 'read_workspace_task', arguments: { id: '<task-id>' } },
} as const satisfies Record<string, WorkspaceToolCall>
