'use client'

import { lazy, Suspense, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { simulatedSecondFactorClient } from '@sssb/kit/adapters/fake/second-factor-client'
import { useSecondFactorStepUp } from '@sssb/kit/components/auth/second-factor-step-up'
import type { SecondFactorClient } from '@sssb/kit/ports/second-factor'

/** The identity provider's half, loaded only in real mode: its client is handed back through the bridge. */
const RealClient = lazy(async () => ({
    default: (await import('@sssb/kit/adapters/real/security-form')).RealSecondFactorClientBridge,
}))

/**
 * A step-up before a sensitive action: `run(call)` makes the call and, where the server answers that a recent second
 * factor is needed, asks for a code and makes the call once more. Render `dialog` once. In simulated mode the code is
 * checked by the Simulator's routes, in real mode by the identity provider's own client.
 */
export function useStepUp({ simulated, locale }: { simulated: boolean; locale: string }): {
    run: (call: () => Promise<Response>) => Promise<Response>
    dialog: ReactNode
} {
    const real = useRef<SecondFactorClient | null>(null)
    const onClient = useCallback((client: SecondFactorClient | null) => {
        real.current = client
    }, [])
    const client = useMemo<Pick<SecondFactorClient, 'verify'>>(
        () =>
            simulated
                ? simulatedSecondFactorClient()
                : {
                      verify: async () => real.current?.verify() ?? { status: 'refused', reason: 'failed' },
                  },
        [simulated],
    )
    const { run, dialog } = useSecondFactorStepUp(client, { securityHref: `/${locale}/security` })
    return {
        run,
        dialog: (
            <>
                {dialog}
                {simulated ? null : (
                    <Suspense fallback={null}>
                        <RealClient onClient={onClient} />
                    </Suspense>
                )}
            </>
        ),
    }
}
