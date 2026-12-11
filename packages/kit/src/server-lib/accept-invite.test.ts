import { describe, expect, it, vi } from 'vitest'
import { acceptInviteRequest } from './accept-invite'

// The registry is `server-only`; the request reader touches no adapter.
vi.mock('../adapters/index', () => ({ db: {} }))

describe('acceptInviteRequest', () => {
    it('reads an invitation id, a name and a locale', () => {
        expect(acceptInviteRequest({ inviteId: 'invite-harbor', name: 'Ada Keeper', locale: 'es' })).toEqual({
            inviteId: 'invite-harbor',
            profile: { name: 'Ada Keeper', locale: 'es' },
        })
        expect(acceptInviteRequest({ inviteId: 'invite-harbor', name: 'Ada Keeper' })).toEqual({
            inviteId: 'invite-harbor',
            profile: { name: 'Ada Keeper' },
        })
    })

    it('accepts a name of exactly the auth port limit, and refuses one past it, a blank one and a non-string', () => {
        expect(acceptInviteRequest({ inviteId: 'invite-harbor', name: 'x'.repeat(256) })).not.toBeNull()
        for (const name of ['x'.repeat(257), '   ', 5, undefined]) {
            expect(acceptInviteRequest({ inviteId: 'invite-harbor', name })).toBeNull()
        }
    })

    it('refuses a missing invitation id and a locale that is not a string', () => {
        expect(acceptInviteRequest({ name: 'Ada Keeper' })).toBeNull()
        expect(acceptInviteRequest({ inviteId: 7, name: 'Ada Keeper' })).toBeNull()
        expect(acceptInviteRequest({ inviteId: 'invite-harbor', name: 'Ada Keeper', locale: 3 })).toBeNull()
    })
})
