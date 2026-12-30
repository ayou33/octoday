import { tr } from './i18n/index.ts'
import { BookOpen, Cable, CalendarRange, Database, Folder, GitFork, Info, KeyRound, LifeBuoy, Settings, Sparkles, SquareSlash, Users, WandSparkles } from 'lucide-react'
import { attentionLabels } from '../shared/task-review.ts'
import type { TaskAttentionKind } from '../shared/task-review.ts'

export const pages = {
  projects: { get label() { return tr('workspace.projects') }, icon: Folder },
  runs: { get label() { return tr('tasks.history') }, icon: Sparkles },
  experiences: { get label() { return tr('common.memory') }, icon: BookOpen },
  plans: { get label() { return tr('common.plans') }, icon: CalendarRange },
  settings: { get label() { return tr('common.enginesApis') }, icon: Cable },
  templates: { get label() { return tr('common.pipelines') }, icon: GitFork },
  commands: { get label() { return tr('common.commandsSkills') }, icon: SquareSlash },
  accounts: { get label() { return tr('common.accounts') }, icon: KeyRound },
  prompts: { get label() { return tr('common.prompts') }, icon: WandSparkles },
  preferences: { get label() { return tr('preferences.preferences') }, icon: Settings },
  storage: { get label() { return tr('common.storage') }, icon: Database },
  collaboration: { get label() { return tr('common.collaboration') }, icon: Users },
  help: { get label() { return tr('common.help') }, icon: LifeBuoy },
  about: { get label() { return tr('common.about') }, icon: Info },
}
export type Page = keyof typeof pages
export const collaborationTabs = ['service', 'storage', 'guests'] as const
export type CollaborationTab = typeof collaborationTabs[number]
export type TaskHistoryScope = { projectId: string; iterationId?: string; archived?: true }
export type AttentionFilters = { projectId?: string; iterationId?: string; kind?: TaskAttentionKind; resolved?: true; returnScope?: TaskHistoryScope }

export function readRoute(hash: string) {
  const [path, query] = hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const [page, id, branch, iterationId] = path.split('/').filter(Boolean)
  const validId = /^[a-z0-9-]{1,100}$/i
  const historyProjectId = params.get('projectId') ?? ''
  const historyIterationId = params.get('iterationId') ?? ''
  const inAttention = page === 'runs' && params.get('attention') === '1'
  const scopeProjectId = inAttention ? params.get('historyProjectId') ?? '' : historyProjectId
  const scopeIterationId = inAttention ? params.get('historyIterationId') ?? '' : historyIterationId
  const historyScope = page === 'runs' && validId.test(scopeProjectId) ? {
    projectId: scopeProjectId, iterationId: validId.test(scopeIterationId) ? scopeIterationId : undefined,
    ...(params.get(inAttention ? 'historyArchived' : 'archived') === '1' && { archived: true }),
  } satisfies TaskHistoryScope : undefined
  const attentionKind = params.get('kind')
  const evidenceStage = params.get('stage')
  const evidenceAttempt = params.get('attempt')
  const experienceStatus = params.get('status')
  const experienceItem = params.get('item')
  const resourceItem = params.get('resource')
  const tab = params.get('tab')
  return { page: (page && Object.hasOwn(pages, page) ? page : 'projects') as Page,
    id: ['projects', 'runs', 'templates', 'experiences'].includes(page) && validId.test(id ?? '') ? id : '',
    iterationId: page === 'projects' && branch === 'iterations' && validId.test(iterationId ?? '') ? iterationId : '',
    focusElements: page === 'projects' && params.get('section') === 'elements',
    collaborationTab: (collaborationTabs as readonly (string | null)[]).includes(tab) ? tab as CollaborationTab : 'service',
    attention: inAttention ? {
      projectId: validId.test(historyProjectId) ? historyProjectId : undefined,
      iterationId: validId.test(historyIterationId) ? historyIterationId : undefined,
      kind: attentionKind && Object.hasOwn(attentionLabels, attentionKind) ? attentionKind as TaskAttentionKind : undefined,
      ...(params.get('resolved') === '1' && { resolved: true }),
      returnScope: historyScope,
    } satisfies AttentionFilters : undefined,
    historyScope,
    turn: page === 'runs' ? params.get('turn') ?? undefined : undefined,
    interaction: page === 'runs' ? params.get('interaction') ?? undefined : undefined,
    focusOverview: page === 'runs' && (params.has('records') || params.has('review')),
    focusReview: page === 'runs' && params.has('review'),
    reviewItemId: page === 'runs' && validId.test(params.get('review') ?? '') ? params.get('review') ?? undefined : undefined,
    focusRecovery: page === 'runs' && params.has('recover'),
    evidence: page === 'runs' && evidenceStage && evidenceAttempt && /^\d{1,5}$/.test(evidenceStage) && /^[1-9]\d{0,5}$/.test(evidenceAttempt)
      ? { stage: Number(evidenceStage), attempt: Number(evidenceAttempt), path: params.get('path') ?? undefined } : undefined,
    executionFocus: page === 'runs' ? params.get('execution') ?? undefined : undefined,
    experienceFilter: page === 'experiences' && experienceStatus && ['pending', 'active', 'dismissed', 'disabled'].includes(experienceStatus)
      ? experienceStatus as 'pending' | 'active' | 'dismissed' | 'disabled' : undefined,
    experienceItem: page === 'experiences' && validId.test(experienceItem ?? '') ? experienceItem! : undefined,
    resourceId: page === 'projects' && validId.test(resourceItem ?? '') ? resourceItem! : undefined }
}

export function resourceHash(projectId: string, iterationId: string | undefined, resourceId?: string) {
  const base = pageHash('projects', projectId, iterationId)
  return resourceId ? `${base}?section=elements&resource=${encodeURIComponent(resourceId)}` : `${base}?section=elements`
}

export function pageHash(page: Page, id = '', iterationId?: string) {
  const path = id ? `/${page}/${id}` : `/${page}`
  return `#${path}${id && page === 'projects' && iterationId ? `/iterations/${iterationId}` : ''}`
}

export function collaborationHash(tab: CollaborationTab = 'service') {
  return tab === 'service' ? pageHash('collaboration') : `${pageHash('collaboration')}?tab=${tab}`
}

export function taskHistoryHash({ projectId, iterationId, archived }: TaskHistoryScope, runId?: string) {
  const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }), ...(archived && { archived: '1' }) })
  return `${pageHash('runs', runId)}?${params}`
}

export function attentionHash({ projectId, iterationId, kind, resolved, returnScope }: AttentionFilters = {}, destination = pageHash('runs')) {
  const params = new URLSearchParams({ attention: '1', ...(projectId && { projectId }),
    ...(iterationId && { iterationId }), ...(kind && { kind }), ...(resolved && { resolved: '1' }),
    ...(returnScope && { historyProjectId: returnScope.projectId }),
    ...(returnScope?.iterationId && { historyIterationId: returnScope.iterationId }),
    ...(returnScope?.archived && { historyArchived: '1' }) })
  return `${destination}${destination.includes('?') ? '&' : '?'}${params}`
}
