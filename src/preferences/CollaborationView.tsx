import { tr } from '../i18n/index.ts'
import type { Catalog } from '../../shared/contracts.ts'
import { CollaborationNotices, CollaborationService, useCollaborationStatus } from '../Collaboration.tsx'
import { SectionHeading } from '../components/ui.tsx'
import { collaborationHash, collaborationTabs } from '../routes.ts'
import type { CollaborationTab } from '../routes.ts'
import { CollaborationGuests } from './CollaborationGuests.tsx'
import { CollaborationStorage } from './CollaborationStorage.tsx'

const tabLabels = { service: 'tabService', storage: 'tabStorage', guests: 'tabGuests' } as const

export function CollaborationView({ catalog, tab }: { catalog: Catalog; tab: CollaborationTab }) {
  const owner = useCollaborationStatus()
  return <>
    <SectionHeading title={tr('common.collaboration')} description={tr('collaboration.pageDescription')} />
    <div className="stack collaboration-view">
      {owner.data && <CollaborationNotices data={owner.data} global />}
      <div className="segmented-tabs" role="tablist" aria-label={tr('collaboration.tabs')}>
        {collaborationTabs.map(key => <button key={key} id={'collaboration-tab-' + key} type="button" role="tab" aria-selected={tab === key}
          aria-controls="collaboration-panel" className={tab === key ? 'active' : undefined}
          onClick={() => window.location.replace(collaborationHash(key))}>{tr(`collaboration.${tabLabels[key]}`)}</button>)}
      </div>
      <div id="collaboration-panel" role="tabpanel" aria-labelledby={'collaboration-tab-' + tab} className="stack">
        {tab === 'service' && <CollaborationService owner={owner} catalog={catalog} />}
        {tab === 'storage' && <CollaborationStorage />}
        {tab === 'guests' && <CollaborationGuests catalog={catalog} owner={owner} />}
      </div>
    </div>
  </>
}
