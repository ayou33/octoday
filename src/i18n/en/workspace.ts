import type zh from '../zh-CN/workspace.ts'

export default {
  backToInbox: "Back to inbox",
  connecting: "Connecting",
  connectingToWorkspace: "Connecting to workspace…",
  execution: "Execution",
  inbox: "Inbox",
  loadingProjectsAndSettings: "Loading projects and settings…",
  localData: "Local data",
  localServiceOffline: "Local service offline",
  localServiceOnline: "Local service online",
  octoday: "OctoDay",
  projects: "Projects",
  restoreIterationRequired: "Restore the archived iteration first",
  restoreTheArchivedProjectFirst: "Restore the archived project first",
  scheduleUnavailable: "Schedule unavailable",
  sourceDeleted: "The source project or iteration was deleted. You cannot continue this task.",
  system: "System",
  taskDetails: "Task details",
  workspace: "Workspace",
} as const satisfies Record<keyof typeof zh, string>
