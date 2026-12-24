import { lazy } from 'react'
import type { ComponentType } from 'react'
import type { Language } from '../../shared/preferences.ts'
import { tr, currentLocale } from '../i18n/index.ts'
import { SectionHeading } from '../components/ui.tsx'
import { HelpSearch } from './HelpSearch.tsx'
import '../styles/help.css'

const articles: Record<Language, ComponentType> = {
  'zh-CN': lazy(() => import('../i18n/zh-CN/HelpContent.tsx')),
  en: lazy(() => import('../i18n/en/HelpContent.tsx')),
}

const topicGroups = [
  { id: 'start', label: 'help.groupStart', topics: [
    { id: 'start', label: 'help.topicStart' },
  ] },
  { id: 'resources', label: 'help.groupResources', topics: [
    { id: 'projects', label: 'help.topicProjects' },
    { id: 'collaboration', label: 'help.topicCollaboration' },
    { id: 'sharing', label: 'help.topicSharing' },
  ] },
  { id: 'tasks', label: 'help.groupTasks', topics: [
    { id: 'tasks', label: 'help.topicTasks' },
    { id: 'context', label: 'help.topicContext' },
    { id: 'execution', label: 'help.topicExecution' },
    { id: 'continuations', label: 'help.topicContinuations' },
    { id: 'plans', label: 'help.topicPlans' },
    { id: 'todos', label: 'help.topicTodos' },
  ] },
  { id: 'setup', label: 'help.groupSetup', topics: [
    { id: 'engines', label: 'help.topicEngines' },
    { id: 'accounts', label: 'help.topicAccounts' },
    { id: 'templates', label: 'help.topicTemplates' },
    { id: 'commands', label: 'help.topicCommands' },
    { id: 'optimizer', label: 'help.topicOptimizer' },
    { id: 'experience', label: 'help.topicExperience' },
  ] },
  { id: 'maintenance', label: 'help.groupMaintenance', topics: [
    { id: 'data', label: 'help.topicData' },
    { id: 'faq', label: 'help.topicFaq' },
  ] },
] as const

export function HelpView() {
  const Content = articles[currentLocale().value]
  function jump(id: string) {
    const section = document.getElementById(`help-${id}`)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  }
  return <>
    <SectionHeading title={tr('common.help')} description={tr('help.searchHint')} />
    <div className="help-layout">
      <HelpSearch key={currentLocale().value} />
      <nav className="panel help-nav" aria-label={tr('help.contents')}>
        {topicGroups.map(group => <div key={group.id} className="help-nav-group" role="group" aria-labelledby={`help-nav-${group.id}`}>
          <div id={`help-nav-${group.id}`} className="help-nav-label">{tr(group.label)}</div>
          {group.topics.map(topic => <button key={topic.id} type="button" onClick={() => jump(topic.id)}>{tr(topic.label)}</button>)}
        </div>)}
      </nav>
      <div className="help-content">
        <Content />
      </div>
    </div>
  </>
}
