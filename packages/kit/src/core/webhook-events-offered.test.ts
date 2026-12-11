import { afterEach, describe, expect, it, vi } from 'vitest'

/** Whether an app offers webhook endpoints (safeinsights/sssb#515), read from the seam's optional export. */

async function offered(set: boolean, value?: unknown): Promise<boolean> {
    vi.resetModules()
    // A mocked module throws on a missing export, so "no export" is an undefined one, which the core reads the same.
    vi.doMock('@sssb/app-config/webhooks', async (importOriginal) => ({
        ...(await importOriginal<Record<string, unknown>>()),
        webhookEndpoints: set ? value : undefined,
    }))
    return (await import('./webhook-events')).WEBHOOK_ENDPOINTS_OFFERED
}

afterEach(() => vi.doUnmock('@sssb/app-config/webhooks'))

describe('WEBHOOK_ENDPOINTS_OFFERED', () => {
    it('is true without the export, as before the setting existed, and false only for an explicit false', async () => {
        expect(await offered(false)).toBe(true)
        expect(await offered(true, true)).toBe(true)
        expect(await offered(true, false)).toBe(false)
        expect(await offered(true, 'false')).toBe(true)
    })
})
