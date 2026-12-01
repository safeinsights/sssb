import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { mailgunSignature } from '../core/webhook-signing'
import { AuthRequiredError } from '../ports/errors'
import { __resetMailgunReplayGuard, forgetMailgunToken, mailgunSenderVerdict, verifyMailgunWebhook } from './mailgun'

// isSimulated is the one thing from '../adapters/index' mailgun.ts touches (real import trips server-only in a
// test env). Mutable so the env-key real-mode branch is exercisable too — the webhook.test.ts pattern.
const state = vi.hoisted(() => ({ fake: true }))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return state.fake
    },
}))

const tmp = makeTestTmpDir('app-mailgun-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    state.fake = true
    delete process.env['MAILGUN_WEBHOOK_SIGNING_KEY']
    __resetMailgunReplayGuard()
})

const TS = '1700000000'
const NOW = new Date(Number(TS) * 1000)
let tokenSeq = 0
/** A fresh token per call so the replay guard doesn't reject an intentionally-valid case. */
function uniqueToken(): string {
    return `token-${tokenSeq++}-${Math.random().toString(36).slice(2)}`
}

describe('verifyMailgunWebhook (simulated mode, dev secret)', () => {
    test('a correctly signed request passes', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
    })

    test('a wrong signature is rejected', () => {
        const token = uniqueToken()
        const signature = mailgunSignature('the-wrong-key', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })

    test('a stale timestamp is rejected', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        const later = new Date((Number(TS) + 10 * 60) * 1000)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, later)).toThrow(AuthRequiredError)
    })

    test('a replayed token (same token twice in the window) is rejected the second time', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe('verifyMailgunWebhook (real mode, env key)', () => {
    test('the configured MAILGUN_WEBHOOK_SIGNING_KEY passes', () => {
        state.fake = false
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = 'real-mg-key-0123456789'
        const token = uniqueToken()
        const signature = mailgunSignature('real-mg-key-0123456789', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
    })

    test('no configured key rejects everything', () => {
        state.fake = false
        delete process.env['MAILGUN_WEBHOOK_SIGNING_KEY']
        const token = uniqueToken()
        const signature = mailgunSignature('whatever', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe('replay guard vs a sender whose clock runs ahead of ours', () => {
    test('a token is refused for as long as its signature is still fresh', () => {
        // The sender's clock is 4 minutes ahead (inside the 5-minute tolerance, both directions).
        const firstSeen = new Date((Number(TS) - 240) * 1000)
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        verifyMailgunWebhook({ timestamp: TS, token, signature }, firstSeen)
        // 5m01s later by OUR clock, but the timestamp is only 61s old: the signature is still fresh.
        const replayAt = new Date(firstSeen.getTime() + 301_000)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, replayAt)).toThrow(AuthRequiredError)
    })
})

describe('forgetMailgunToken', () => {
    test('a forgotten token (its handler failed) verifies again, so the retry is processed', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)
        forgetMailgunToken(token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe("mailgunSenderVerdict: the DKIM domains in Mailgun's own, topmost Authentication-Results", () => {
    const MAILGUN_AR =
        'mxa.mailgun.org; dkim=pass (2048-bit key; unprotected) header.d=example.test header.i=@example.test ' +
        'header.s=s1 header.b=abc; spf=pass (mxa.mailgun.org: domain of ada@example.test designates 192.0.2.1 as ' +
        'permitted sender) smtp.mailfrom=ada@example.test; dmarc=pass header.from=example.test'
    const form = (headers: unknown): FormData => {
        const data = new FormData()
        if (headers !== undefined)
            data.set('message-headers', typeof headers === 'string' ? headers : JSON.stringify(headers))
        return data
    }

    test('reads each passing DKIM result of the header Mailgun wrote at the top', () => {
        const verdict = mailgunSenderVerdict(
            form([
                ['X-Mailgun-Incoming', 'Yes'],
                ['Authentication-Results', `${MAILGUN_AR}; dkim=pass header.d=esp.test; dkim=fail header.d=other.test`],
                ['Received', 'from mail.example.test by mxa.mailgun.org'],
                ['From', 'Ada <ada@example.test>'],
            ]),
        )
        expect(verdict).toEqual({ dkimPass: ['example.test', 'esp.test'] })
    })

    test("ignores a sender's own Authentication-Results below Mailgun's", () => {
        const verdict = mailgunSenderVerdict(
            form([
                ['Authentication-Results', 'mxa.mailgun.org; dkim=fail header.d=forger.test'],
                ['Authentication-Results', 'mxa.mailgun.org; dkim=pass header.d=example.test'],
                ['From', 'ada@example.test'],
            ]),
        )
        expect(verdict).toEqual({ dkimPass: [] })
    })

    test.each([
        ['no message-headers', undefined],
        ['message-headers that are not JSON', '{not json'],
        ['message-headers that are not a list', { from: 'x' }],
        ['no Authentication-Results at all', [['From', 'ada@example.test']]],
        [
            'a topmost one written by another server',
            [['Authentication-Results', 'mx.forger.test; dkim=pass header.d=example.test']],
        ],
        [
            'one naming Mailgun only in a later word',
            [['Authentication-Results', 'mx.forger.test mxa.mailgun.org; dkim=pass header.d=example.test']],
        ],
    ])('is no verdict with %s', (_, headers) => {
        expect(mailgunSenderVerdict(form(headers))).toBeNull()
    })

    test('names no domain for a pass without header.d, nor for header.i, nor for a comment that looks like a result', () => {
        expect(
            mailgunSenderVerdict(
                form([
                    [
                        'authentication-results',
                        'MXB.EU.MAILGUN.ORG 1; dkim=pass header.i=@example.test; dkim=neutral (dkim=pass header.d=x.test) header.d=y.test',
                    ],
                ]),
            ),
        ).toEqual({ dkimPass: [] })
    })

    test('takes another authserv-id when the caller names it', () => {
        const headers = [['Authentication-Results', 'mx.relay.test; dkim=pass header.d=example.test']]
        expect(mailgunSenderVerdict(form(headers), ['mx.relay.test'])).toEqual({ dkimPass: ['example.test'] })
    })
})
