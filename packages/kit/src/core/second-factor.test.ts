import { describe, expect, it } from 'vitest'
import {
    BACKUP_CODE_COUNT,
    BACKUP_CODE_LENGTH,
    NO_SECOND_FACTOR,
    formatBackupCode,
    generateBackupCodes,
    hasSecondFactor,
    normalizeBackupCode,
    passedSecondFactor,
    secondFactorState,
    sessionSecondFactorFrom,
} from './second-factor'

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

describe('secondFactorState: the one place the invariant lives', () => {
    it.each([
        [{ authenticator: false, phone: false, backupCodes: false }, [], false],
        [{ authenticator: true, phone: false, backupCodes: false }, ['authenticator'], false],
        [{ authenticator: true, phone: false, backupCodes: true }, ['authenticator'], true],
        [{ authenticator: false, phone: true, backupCodes: true }, ['phone'], true],
        [{ authenticator: true, phone: true, backupCodes: false }, ['authenticator', 'phone'], false],
        [{ authenticator: true, phone: true, backupCodes: true }, ['authenticator', 'phone'], true],
    ] as const)('%j gives factors %j and backup codes %s', (input, factors, backupCodes) => {
        expect(secondFactorState(input)).toEqual({ factors, backupCodes })
    })

    it('has no backup codes without a factor: codes alone never count', () => {
        const state = secondFactorState({ authenticator: false, phone: false, backupCodes: true })
        expect(state).toEqual({ factors: [], backupCodes: false })
        expect(state).toBe(NO_SECOND_FACTOR)
    })

    it('counts only a literal true: a loosely typed caller that passes a string or a number makes no factor', () => {
        const loose = { authenticator: 'false', phone: 1, backupCodes: 'yes' } as never
        expect(secondFactorState(loose)).toBe(NO_SECOND_FACTOR)
        const state = secondFactorState({ authenticator: true, phone: false, backupCodes: 'yes' as never })
        expect(state).toEqual({ factors: ['authenticator'], backupCodes: false })
    })

    it('lists factors in a fixed order, whatever order the input was written in', () => {
        expect(secondFactorState({ phone: true, backupCodes: false, authenticator: true }).factors).toEqual([
            'authenticator',
            'phone',
        ])
    })

    it('hands out frozen values, so one caller cannot change what another reads', () => {
        expect(Object.isFrozen(NO_SECOND_FACTOR)).toBe(true)
        expect(Object.isFrozen(NO_SECOND_FACTOR.factors)).toBe(true)
        const state = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
        expect(Object.isFrozen(state)).toBe(true)
        expect(Object.isFrozen(state.factors)).toBe(true)
    })
})

describe('hasSecondFactor', () => {
    it('is true for a person with a factor, whichever it is', () => {
        expect(
            hasSecondFactor({
                secondFactor: secondFactorState({ authenticator: true, phone: false, backupCodes: false }),
            }),
        ).toBe(true)
        expect(
            hasSecondFactor({
                secondFactor: secondFactorState({ authenticator: false, phone: true, backupCodes: false }),
            }),
        ).toBe(true)
    })

    it('is false for a person with nothing, and for backup codes with no factor behind them', () => {
        expect(hasSecondFactor({ secondFactor: NO_SECOND_FACTOR })).toBe(false)
        // A hand-built state that breaks the invariant still reads as no factor: only `factors` counts.
        expect(hasSecondFactor({ secondFactor: { factors: [], backupCodes: true } })).toBe(false)
    })

    it('is false when the user does not say, and when there is no user (fail-closed)', () => {
        expect(hasSecondFactor({})).toBe(false)
        expect(hasSecondFactor({ secondFactor: undefined })).toBe(false)
        expect(hasSecondFactor(null)).toBe(false)
        expect(hasSecondFactor(undefined)).toBe(false)
    })

    it('is false for a state whose factors holds nothing it knows', () => {
        expect(hasSecondFactor({ secondFactor: { factors: ['bogus'], backupCodes: true } as never })).toBe(false)
        expect(hasSecondFactor({ secondFactor: { factors: [null, 7], backupCodes: false } as never })).toBe(false)
        expect(hasSecondFactor({ secondFactor: { factors: ['bogus', 'phone'], backupCodes: false } as never })).toBe(
            true,
        )
    })

    it('is false for a state whose factors is not a list', () => {
        expect(hasSecondFactor({ secondFactor: { factors: 'authenticator', backupCodes: false } as never })).toBe(false)
        expect(hasSecondFactor({ secondFactor: { backupCodes: true } as never })).toBe(false)
    })
})

/** A deterministic source with no pattern a code could repeat from: a small LCG. */
function lcg(seed: number) {
    let state = seed
    return (length: number) => {
        const out = new Uint8Array(length)
        for (let i = 0; i < length; i++) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0
            out[i] = state >>> 24
        }
        return out
    }
}

/** A random source that replays the bytes it is given, in order, then carries on with a patternless stream. */
function scripted(bytes: number[]) {
    let at = 0
    const rest = lcg(7)
    return (length: number) => {
        const out = new Uint8Array(length)
        for (let i = 0; i < length; i++) out[i] = at < bytes.length ? bytes[at++]! : rest(1)[0]!
        return out
    }
}

describe('generateBackupCodes', () => {
    it('makes ten codes of ten characters from the alphabet with no look-alikes', () => {
        const codes = generateBackupCodes(lcg(1))
        expect(codes).toHaveLength(BACKUP_CODE_COUNT)
        expect(BACKUP_CODE_COUNT).toBe(10)
        expect(BACKUP_CODE_LENGTH).toBe(10)
        for (const code of codes) {
            expect(code).toHaveLength(BACKUP_CODE_LENGTH)
            expect([...code].every((char) => ALPHABET.includes(char))).toBe(true)
        }
        expect(new Set(codes.join(''))).not.toContain('0')
        expect(ALPHABET).toHaveLength(31)
    })

    it('are distinct: a code the set already holds is drawn again', () => {
        // The first two codes' bytes are the same; the third is different, and so are the rest.
        const same = Array<number>(10).fill(5)
        const script = [...same, ...same, ...Array.from({ length: 10 * 9 }, (_, i) => (i * 7 + 3) % 248)]
        const codes = generateBackupCodes(scripted(script))
        expect(codes).toHaveLength(BACKUP_CODE_COUNT)
        expect(new Set(codes).size).toBe(BACKUP_CODE_COUNT)
        // byte 5 is 'f' in the alphabet
        expect(codes.filter((code) => code === 'ffffffffff')).toHaveLength(1)
    })

    it('draws without modulo bias: a byte at 248 or above is thrown away, never folded onto a character', () => {
        // Bytes 248..255 would map to the first eight characters if taken modulo 31 (an 8/256 excess on a..h).
        // Fed only rejected bytes plus a fixed tail, the generator must skip every rejected one.
        const rejected = [248, 249, 250, 251, 252, 253, 254, 255]
        const script = [...rejected, ...rejected, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        const first = generateBackupCodes(scripted(script))[0]!
        // The first code is the first ten ACCEPTED bytes, in order: the sixteen rejected ones leave no trace.
        expect(first).toBe([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((byte) => ALPHABET[byte]).join(''))
    })

    it('accepts byte 247 (the last unbiased one) and maps each accepted byte by its remainder', () => {
        // 247 % 31 === 30 -> the last character; 31 % 31 === 0 -> the first.
        const script = [247, 31, 62, 93, 124, 155, 186, 217, 0, 30]
        const first = generateBackupCodes(scripted(script))[0]!
        expect(first).toBe(script.map((byte) => ALPHABET[byte % 31]).join(''))
        expect(first.startsWith(ALPHABET[30]!)).toBe(true)
    })

    it('draws every character about equally often over a long deterministic run', () => {
        const counts = new Map<string, number>()
        const random = lcg(42)
        for (let round = 0; round < 200; round++) {
            for (const code of generateBackupCodes(random)) {
                for (const char of code) counts.set(char, (counts.get(char) ?? 0) + 1)
            }
        }
        // 200 rounds x 100 characters = 20000 draws over 31 characters: 645 each, a spread of about 25 either way.
        expect(counts.size).toBe(31)
        for (const count of counts.values()) {
            expect(count).toBeGreaterThan(520)
            expect(count).toBeLessThan(770)
        }
    })

    it('refuses a source that gives nothing, and one that repeats itself', () => {
        expect(() => generateBackupCodes(() => new Uint8Array(0))).toThrow(/no bytes/)
        expect(() => generateBackupCodes((length) => new Uint8Array(length).fill(9))).toThrow(/repeats/)
        expect(() => generateBackupCodes((length) => new Uint8Array(length).fill(0xff))).toThrow(/no usable bytes/)
    })
})

describe('normalizeBackupCode and formatBackupCode', () => {
    it('lowercases and strips whitespace and hyphens', () => {
        expect(normalizeBackupCode(' ABCDE-fghjk ')).toBe('abcdefghjk')
        expect(normalizeBackupCode('abc de\tfg\nhjk')).toBe('abcdefghjk')
        expect(normalizeBackupCode('abcde--fghjk')).toBe('abcdefghjk')
        expect(normalizeBackupCode('')).toBe('')
    })

    it('leaves other characters alone: the comparison decides', () => {
        expect(normalizeBackupCode('abc_de.fg')).toBe('abc_de.fg')
    })

    it('shows a code in two groups of five, and reads its own display back', () => {
        const code = 'abcdefghjk'
        expect(formatBackupCode(code)).toBe('abcde-fghjk')
        expect(normalizeBackupCode(formatBackupCode(code))).toBe(code)
        expect(formatBackupCode('ABCDE fghjk')).toBe('abcde-fghjk')
    })

    it('round-trips generated codes', () => {
        for (const code of generateBackupCodes(lcg(9))) {
            expect(normalizeBackupCode(formatBackupCode(code))).toBe(code)
            expect(formatBackupCode(code)).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/)
        }
    })
})

describe("the session's second factor", () => {
    it("reads Clerk's factor-verification age: the second entry, whole minutes, zero or more", () => {
        expect(sessionSecondFactorFrom([3, 0])).toEqual({ ageMinutes: 0 })
        expect(sessionSecondFactorFrom([-1, 42])).toEqual({ ageMinutes: 42 })
        for (const none of [
            [0, -1],
            [-1, -1],
            null,
            undefined,
            [],
            [0],
            [0, 1.5],
            [0, '2'],
            [0, Number.NaN],
            7,
            '0,0',
        ]) {
            expect(sessionSecondFactorFrom(none), JSON.stringify(none)).toBeUndefined()
        }
    })

    it('says a session passed one, within an age when given, and fails closed on anything else', () => {
        expect(passedSecondFactor({ sessionSecondFactor: { ageMinutes: 0 } })).toBe(true)
        expect(passedSecondFactor({ sessionSecondFactor: { ageMinutes: 10 } }, 10)).toBe(true)
        expect(passedSecondFactor({ sessionSecondFactor: { ageMinutes: 11 } }, 10)).toBe(false)
        expect(passedSecondFactor({})).toBe(false)
        expect(passedSecondFactor(null)).toBe(false)
        expect(passedSecondFactor({ sessionSecondFactor: { ageMinutes: -1 } })).toBe(false)
        // What a person has set up is not what the session passed.
        expect(
            passedSecondFactor({
                secondFactor: secondFactorState({ authenticator: true, phone: false, backupCodes: true }),
            } as never),
        ).toBe(false)
    })
})
