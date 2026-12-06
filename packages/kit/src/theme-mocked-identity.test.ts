import { tenants } from '@sssb/app-config/seed'
import { describe, expect, it, vi } from 'vitest'
import { getTenantTheme } from './theme'

// An app's test that mocks the identity seam need not name `themeTokens`: Vitest's mock throws on reading a key its
// factory did not return.
vi.mock('@sssb/app-config/identity', () => ({ APP_SLUG: 'mocked' }))

describe('getTenantTheme under a mocked identity seam without themeTokens', () => {
    it('themes as with no deployment tokens', () => {
        expect(getTenantTheme().primaryColor).toBe(tenants[0]!.themePrimaryColor)
    })
})
