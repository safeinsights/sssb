import { useState } from 'react'
import { PersonalDataHeldNoticeScreen } from '../components/personal-data/held-notice-screen'
import { PersonalDataRequestsScreen } from '../components/personal-data/requests-screen'
import type { PersonalDataAcceptanceHit } from '../core/personal-data-view'
import type { DemoPersonalData } from './contracts'

/**
 * The operators' screen and the held notice's page, as the static demo's hash routes serve them (`#/personal-data`,
 * `#/personal-data/held/<id>`): the kit's own screens, driven by the world's personal-data twin instead of fetch. Each
 * holds only what its server glue holds (the address looked up, the pause that took).
 */

/** The operators' page. The address last looked up is kept, and the person re-read from the world on every render. */
export function PersonalDataOperatorsRoute({ data }: { data: DemoPersonalData }) {
    const [email, setEmail] = useState<string | null>(null)
    const [hits, setHits] = useState<PersonalDataAcceptanceHit[] | null>(null)
    return (
        <PersonalDataRequestsScreen
            requests={data.operatorRows}
            found={email === null ? null : (data.findPerson(email) ?? 'not-found')}
            acceptanceHits={hits}
            onFind={async (address) => setEmail(address)}
            onApprove={data.approve}
            onPause={data.pause}
            onResume={data.resume}
            onCancel={data.cancel}
            onRequestExportFor={data.requestExportFor}
            onRequestEraseFor={data.requestEraseFor}
            onFindAcceptances={async (address) => setHits(data.findAcceptances(address))}
        />
    )
}

/** What a held notice's link opens. The notice is read once, as the server glue fetches it once, so it stays up after the pause. */
export function PersonalDataHeldNoticeRoute({ data, requestId }: { data: DemoPersonalData; requestId: string }) {
    const [notice] = useState(() => data.heldNotice(requestId))
    const [paused, setPaused] = useState(false)
    return (
        <PersonalDataHeldNoticeScreen
            notice={notice}
            paused={paused}
            onPause={async (reason) => {
                await data.pause(requestId, reason)
                setPaused(true)
            }}
        />
    )
}
