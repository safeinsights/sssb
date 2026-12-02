import { describe, expect, it } from 'vitest'
import {
    TOTP_DIGITS,
    TOTP_PERIOD_SECONDS,
    base32Decode,
    base32Encode,
    generateTotpSecret,
    hotp,
    otpauthUri,
    totpCode,
    totpStep,
    verifyTotp,
} from './totp'
import * as e2e from '../testing/e2e'

const ascii = (text: string) => new TextEncoder().encode(text)
/** RFC 4226 Appendix D's and RFC 6238 Appendix B's SHA-1 secret: the ASCII string "12345678901234567890". */
const RFC_SECRET = ascii('12345678901234567890')
const RFC_SECRET_BASE32 = base32Encode(RFC_SECRET)

describe('constants', () => {
    it('are the values every authenticator app accepts', () => {
        expect(TOTP_PERIOD_SECONDS).toBe(30)
        expect(TOTP_DIGITS).toBe(6)
    })
})

describe('hotp (RFC 4226 Appendix D)', () => {
    it.each([
        [0, '755224'],
        [1, '287082'],
        [2, '359152'],
        [3, '969429'],
        [4, '338314'],
        [5, '254676'],
        [6, '287922'],
        [7, '162583'],
        [8, '399871'],
        [9, '520489'],
    ])('counter %i is %s', (counter, code) => {
        expect(hotp(RFC_SECRET, counter)).toBe(code)
    })

    it('zero-pads', () => {
        // Counter 30 is the first under this secret whose 6-digit code starts with a zero (a value under 100000).
        const codes = Array.from({ length: 200 }, (_, counter) => hotp(RFC_SECRET, counter))
        expect(codes.some((code) => code.startsWith('0'))).toBe(true)
        expect(codes.every((code) => /^\d{6}$/.test(code))).toBe(true)
    })

    it('is right for a counter above 2^32 (the high word of the 8 bytes)', () => {
        // Cross-checked with node:crypto's HMAC-SHA1 over the 8-byte counter 0x0000_0001_0000_0000, which is where the expected value comes from.
        expect(hotp(RFC_SECRET, 2 ** 32, 8)).toBe('55999456')
        expect(hotp(RFC_SECRET, 2 ** 32)).not.toBe(hotp(RFC_SECRET, 0))
        expect(hotp(RFC_SECRET, 2 ** 32 + 1)).not.toBe(hotp(RFC_SECRET, 2 ** 32))
    })

    it('refuses a counter or digit count that is a caller mistake', () => {
        expect(() => hotp(RFC_SECRET, -1)).toThrow(RangeError)
        expect(() => hotp(RFC_SECRET, 1.5)).toThrow(RangeError)
        expect(() => hotp(RFC_SECRET, Number.NaN)).toThrow(RangeError)
        expect(() => hotp(RFC_SECRET, 0, 0)).toThrow(RangeError)
        expect(() => hotp(RFC_SECRET, 0, 11)).toThrow(RangeError)
    })
})

describe('TOTP (RFC 6238 Appendix B, SHA-1, 8 digits)', () => {
    it.each([
        [59, '94287082'],
        [1111111109, '07081804'],
        [1111111111, '14050471'],
        [1234567890, '89005924'],
        [2000000000, '69279037'],
        [20000000000, '65353130'],
    ])('at T=%i the code is %s', (seconds, code) => {
        expect(hotp(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(code)
    })

    it('shows the last six digits of the 8-digit code as the 6-digit one', () => {
        expect(totpCode(RFC_SECRET_BASE32, 59_000)).toBe('287082')
        expect(totpCode(RFC_SECRET_BASE32, 1111111109_000)).toBe('081804')
    })

    it('steps over thirty-second boundaries', () => {
        expect(totpStep(0)).toBe(0)
        expect(totpStep(29_999)).toBe(0)
        expect(totpStep(30_000)).toBe(1)
        expect(totpStep(59_000)).toBe(1)
        expect(totpStep(1_700_000_000_123)).toBe(56_666_666)
    })

    it('throws on a secret that is not base32', () => {
        expect(() => totpCode('not base32!', 0)).toThrow(/base32/)
        expect(() => totpCode('', 0)).toThrow(/base32/)
    })
})

describe('base32 (RFC 4648)', () => {
    // RFC 4648 §10, unpadded.
    const VECTORS: [string, string][] = [
        ['', ''],
        ['f', 'MY'],
        ['fo', 'MZXQ'],
        ['foo', 'MZXW6'],
        ['foob', 'MZXW6YQ'],
        ['fooba', 'MZXW6YTB'],
        ['foobar', 'MZXW6YTBOI'],
    ]

    it.each(VECTORS)('encodes %j as %s', (plain, encoded) => {
        expect(base32Encode(ascii(plain))).toBe(encoded)
    })

    it.each(VECTORS.filter(([plain]) => plain !== ''))(
        'decodes %s back, padded or not, in any case',
        (plain, encoded) => {
            const padded = encoded + '='.repeat((8 - (encoded.length % 8)) % 8)
            expect(base32Decode(encoded)).toEqual(ascii(plain))
            expect(base32Decode(padded)).toEqual(ascii(plain))
            expect(base32Decode(encoded.toLowerCase())).toEqual(ascii(plain))
        },
    )

    it('ignores spaces and line breaks, as a secret is shown in groups', () => {
        expect(base32Decode('MZXW 6YTB OI')).toEqual(ascii('foobar'))
        expect(base32Decode(' mzxw6ytboi\n')).toEqual(ascii('foobar'))
    })

    it('is null for any other character, padding in the middle, or nothing at all', () => {
        expect(base32Decode('MZXW1')).toBeNull() // 1 is not in the alphabet
        expect(base32Decode('MZXW0YTB')).toBeNull()
        expect(base32Decode('MZ=XQ')).toBeNull()
        expect(base32Decode('MZXW6-YTB')).toBeNull()
        expect(base32Decode('')).toBeNull()
        // Characters that Unicode upper-casing would turn into letters are still not base32.
        expect(base32Decode('ß')).toBeNull()
        expect(base32Decode('ı'.repeat(8))).toBeNull()
        expect(base32Decode('ﬀﬀ')).toBeNull()
        expect(base32Decode('   ')).toBeNull()
        expect(base32Decode('====')).toBeNull()
    })

    it('strips trailing padding however long, and refuses padding that does not end the text', () => {
        expect(base32Decode(`MZXW6YTBOI${'='.repeat(1000)}`)).toEqual(ascii('foobar'))
        expect(base32Decode('MZXW6YTBOI= =\n=')).toEqual(ascii('foobar'))
        expect(base32Decode('MZXW6YTBOI=A')).toBeNull()
    })

    it('answers in linear time on a long run of padding that does not end the text', () => {
        // A regex anchored at the end took time quadratic in this run; the loop takes one pass.
        const hostile = `${'='.repeat(50_000)}x`
        const started = performance.now()
        expect(base32Decode(hostile)).toBeNull()
        expect(base32Decode(`${'='.repeat(50_000)}A`)).toBeNull()
        // The old regex took about a second per call at this length; the loop, well under a millisecond.
        expect(performance.now() - started).toBeLessThan(1000)
    })

    it('round-trips every length of bytes', () => {
        for (let length = 1; length <= 64; length++) {
            const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length * 11) & 0xff)
            const encoded = base32Encode(bytes)
            expect(encoded).toMatch(/^[A-Z2-7]+$/)
            expect(base32Decode(encoded)).toEqual(bytes)
        }
    })
})

describe('verifyTotp', () => {
    const NOW = 1_700_000_000_000
    const step = totpStep(NOW)
    const codeAt = (s: number) => hotp(RFC_SECRET, s)

    it('accepts the current code, and says which step it matched', () => {
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step), NOW)).toEqual({ ok: true, step })
    })

    it('accepts one step either side by default, and no more', () => {
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step - 1), NOW)).toEqual({ ok: true, step: step - 1 })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step + 1), NOW)).toEqual({ ok: true, step: step + 1 })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step - 2), NOW)).toEqual({ ok: false })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step + 2), NOW)).toEqual({ ok: false })
    })

    it('takes the window as given: 0 is the current step only, 2 reaches two either side', () => {
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step + 1), NOW, { window: 0 })).toEqual({ ok: false })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step), NOW, { window: 0 })).toEqual({ ok: true, step })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step - 2), NOW, { window: 2 })).toEqual({
            ok: true,
            step: step - 2,
        })
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step + 3), NOW, { window: 2 })).toEqual({ ok: false })
        expect(() => verifyTotp(RFC_SECRET_BASE32, '123456', NOW, { window: -1 })).toThrow(RangeError)
        expect(() => verifyTotp(RFC_SECRET_BASE32, '123456', NOW, { window: 0.5 })).toThrow(RangeError)
    })

    it('refuses a code at or before afterStep, whatever the window says (replay)', () => {
        const accepted = verifyTotp(RFC_SECRET_BASE32, codeAt(step), NOW)
        expect(accepted).toEqual({ ok: true, step })
        // The same code again: its step is the one already used.
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step), NOW, { afterStep: step })).toEqual({ ok: false })
        // An earlier step in the window is refused too.
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step - 1), NOW, { afterStep: step })).toEqual({ ok: false })
        // A later one is the way forward.
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step + 1), NOW, { afterStep: step })).toEqual({
            ok: true,
            step: step + 1,
        })
        // An undefined afterStep is no replay guard, as when nothing has been accepted yet.
        expect(verifyTotp(RFC_SECRET_BASE32, codeAt(step), NOW, { afterStep: undefined })).toEqual({ ok: true, step })
    })

    it('counts the latest step when one code matches two, so it cannot be replayed for the other', () => {
        // A code repeats within a wide window about once in 200 secrets; scripted, so the search is the same every run.
        const WIDE = 50
        for (let seed = 0; seed < 5_000; seed++) {
            const secret = Uint8Array.from([seed & 0xff, (seed >> 8) & 0xff, 7, 7, 7, 7, 7, 7, 7, 7])
            const seen = new Map<string, number>()
            for (let s = step - WIDE; s <= step + WIDE; s++) {
                const code = hotp(secret, s)
                const earlier = seen.get(code)
                if (earlier === undefined) {
                    seen.set(code, s)
                    continue
                }
                const encoded = base32Encode(secret)
                expect(verifyTotp(encoded, code, NOW, { window: WIDE })).toEqual({ ok: true, step: s })
                // Having used the later step, the earlier one's claim on the same code is gone too.
                expect(verifyTotp(encoded, code, NOW, { window: WIDE, afterStep: s })).toEqual({ ok: false })
                return
            }
        }
        throw new Error('no secret with a repeated code found; widen the search')
    })

    it('trims the code and accepts only six digits', () => {
        const code = codeAt(step)
        expect(verifyTotp(RFC_SECRET_BASE32, ` ${code}\n`, NOW)).toEqual({ ok: true, step })
        for (const bad of [
            '',
            '12345',
            `${code}0`,
            `${code.slice(0, 3)} ${code.slice(3)}`,
            'abcdef',
            '１２３４５６',
            '12345a',
        ]) {
            expect(verifyTotp(RFC_SECRET_BASE32, bad, NOW)).toEqual({ ok: false })
        }
    })

    it('is { ok: false }, never a throw, for a secret that is not base32', () => {
        expect(verifyTotp('not base32!', '123456', NOW)).toEqual({ ok: false })
        expect(verifyTotp('', '123456', NOW)).toEqual({ ok: false })
    })

    it('reads a secret as an app shows it: lower case, in groups', () => {
        const spaced = RFC_SECRET_BASE32.toLowerCase().replace(/(.{4})/g, '$1 ')
        expect(verifyTotp(spaced, codeAt(step), NOW)).toEqual({ ok: true, step })
    })

    it('does not accept the code of another secret', () => {
        const other = base32Encode(ascii('another secret!!!!!!'))
        expect(verifyTotp(other, codeAt(step), NOW)).toEqual({ ok: false })
    })

    it('does not run before step 0', () => {
        expect(verifyTotp(RFC_SECRET_BASE32, hotp(RFC_SECRET, 0), 0)).toEqual({ ok: true, step: 0 })
        expect(verifyTotp(RFC_SECRET_BASE32, hotp(RFC_SECRET, 1), 0)).toEqual({ ok: true, step: 1 })
    })
})

describe('generateTotpSecret', () => {
    it('is 20 random bytes as 32 base32 characters', () => {
        const wanted: number[] = []
        const secret = generateTotpSecret((length) => {
            wanted.push(length)
            return Uint8Array.from({ length }, (_, i) => i)
        })
        expect(wanted).toEqual([20])
        expect(secret).toHaveLength(32)
        expect(secret).toMatch(/^[A-Z2-7]{32}$/)
        expect(base32Decode(secret)).toEqual(Uint8Array.from({ length: 20 }, (_, i) => i))
    })

    it('refuses a source that gives the wrong number of bytes', () => {
        expect(() => generateTotpSecret(() => new Uint8Array(10))).toThrow(/10 bytes/)
    })
})

describe('otpauthUri', () => {
    it('is the Key URI an authenticator app reads, every part encoded', () => {
        expect(otpauthUri({ issuer: 'Acme Co', account: 'ada@example.test', secret: 'JBSWY3DPEHPK3PXP' })).toBe(
            'otpauth://totp/Acme%20Co:ada%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Acme%20Co' +
                '&algorithm=SHA1&digits=6&period=30',
        )
    })

    it('cannot be bent by a separator in the issuer or the account', () => {
        const uri = otpauthUri({ issuer: 'A:B&c=d', account: 'x/y?z#w', secret: 'ABC' })
        expect(uri).toBe(
            'otpauth://totp/A%3AB%26c%3Dd:x%2Fy%3Fz%23w?secret=ABC&issuer=A%3AB%26c%3Dd&algorithm=SHA1&digits=6&period=30',
        )
        const parsed = new URL(uri)
        expect(parsed.searchParams.get('issuer')).toBe('A:B&c=d')
        expect(parsed.searchParams.get('secret')).toBe('ABC')
        expect(parsed.searchParams.get('period')).toBe('30')
    })
})

describe('@sssb/kit/testing/e2e', () => {
    it('hands a Playwright spec the same totpCode and period', () => {
        expect(e2e.totpCode).toBe(totpCode)
        expect(e2e.TOTP_PERIOD_SECONDS).toBe(TOTP_PERIOD_SECONDS)
    })
})
