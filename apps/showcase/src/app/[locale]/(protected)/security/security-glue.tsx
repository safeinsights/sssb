'use client'

import { useRouter } from 'next/navigation'
import { useMemo } from 'react'
import { simulatedSecondFactorClient } from '@sssb/kit/adapters/fake/second-factor-client'
import { SecurityScreen } from '@sssb/kit/components/auth/security-screen'
import type { SecondFactorState } from '@sssb/kit/core/second-factor'

/**
 * Client half of the simulated-mode security page: the screen over the Simulator's second-factor routes. After a
 * change the server's view of the person is read again, so what the rest of the app shows follows.
 */
export function SecurityGlue({ initial }: { initial?: SecondFactorState | undefined }) {
    const router = useRouter()
    const client = useMemo(() => simulatedSecondFactorClient(), [])
    return <SecurityScreen client={client} initial={initial} onChanged={() => router.refresh()} />
}
