/**
 * Time-based one-time passwords (RFC 6238 over RFC 4226), base32 (RFC 4648) and the `otpauth://` URI an authenticator
 * app scans — PURE, ISOMORPHIC TypeScript (ADR-0006, lint-enforced). It is plain TS over bytes, on its own SHA-1
 * (./sha1.ts), for the reason ./webhook-hmac.ts is: the SAME code has to run in the fake adapter on the server AND in
 * the `file://` static demo, where Web Crypto is async and its secure-context guarantee is not reliable, and a node
 * builtin can't be bundled (build notes, "A pure isomorphic HMAC beats Web Crypto for the `file://` twin"). Correctness
 * is pinned by `totp.test.ts` against the RFC's own vectors, and ./sha1.ts against `node:crypto`.
 *
 * The parameters are the ones every authenticator app accepts: HMAC-SHA1, 30-second steps, 6 digits. Randomness is the
 * caller's (`generateTotpSecret` takes the source), so this module reads no global and a test can script it.
 *
 * SEAM-FREE: it imports only ./sha1.ts, which imports nothing, so `@sssb/kit/testing/e2e` ships `totpCode` to a
 * Playwright spec (the two files are on that build's allowed set).
 */
import { hmacSha1 } from './sha1'

/** The length of one time step, in seconds (RFC 6238's default). */
export const TOTP_PERIOD_SECONDS = 30

/** The length of a code. */
export const TOTP_DIGITS = 6

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const BASE32_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
    [...BASE32_ALPHABET].map((char, index) => [char, index]),
)

/** `bytes` as RFC 4648 base32: uppercase, no padding. */
export function base32Encode(bytes: Uint8Array): string {
    let out = ''
    let buffer = 0
    let bits = 0
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte
        bits += 8
        while (bits >= 5) {
            out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31]!
            bits -= 5
        }
        // Keep only the bits not yet written, so the buffer never outgrows a 32-bit integer.
        buffer &= (1 << bits) - 1
    }
    if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31]!
    return out
}

const EQUALS_SIGN = 0x3d

/**
 * The bytes a base32 text names: case-insensitive, with spaces (a secret is shown in groups) and trailing `=` padding
 * ignored. `null` for any other character, and for a text that names no bytes at all.
 */
export function base32Decode(text: string): Uint8Array | null {
    const spaceless = text.replace(/\s+/g, '')
    // Trailing padding, stripped by walking back from the end: a regex anchored at the end (`/=+$/`) retries from every
    // `=` of a long run that does not end the text, which is quadratic in the length of untrusted input.
    let end = spaceless.length
    while (end > 0 && spaceless.charCodeAt(end - 1) === EQUALS_SIGN) end--
    const cleaned = spaceless.slice(0, end)
    // The alphabet is checked BEFORE case is folded: Unicode upper-casing turns some other characters ('ß') into letters.
    if (!/^[A-Za-z2-7]*$/.test(cleaned)) return null
    const out: number[] = []
    let buffer = 0
    let bits = 0
    for (const char of cleaned.toUpperCase()) {
        const value = BASE32_INDEX[char]
        if (value === undefined) return null
        buffer = (buffer << 5) | value
        bits += 5
        if (bits >= 8) {
            out.push((buffer >>> (bits - 8)) & 0xff)
            bits -= 8
            buffer &= (1 << bits) - 1
        }
    }
    return out.length > 0 ? Uint8Array.from(out) : null
}

/**
 * RFC 4226's HOTP: the `digits`-digit, zero-padded code for `counter` under `secret`. The counter is an 8-byte
 * big-endian integer, so a counter past 2^32 is right (a TOTP step stays below it until the year 6000, but the
 * function is the RFC's). A counter that is not a non-negative safe integer, and `digits` outside 1-10, throw: they are
 * a caller's mistake, never a person's input.
 */
export function hotp(secret: Uint8Array, counter: number, digits: number = TOTP_DIGITS): string {
    if (!Number.isSafeInteger(counter) || counter < 0) throw new RangeError(`hotp: bad counter ${counter}`)
    if (!Number.isInteger(digits) || digits < 1 || digits > 10) throw new RangeError(`hotp: bad digit count ${digits}`)
    const message = new Uint8Array(8)
    const view = new DataView(message.buffer)
    view.setUint32(0, Math.floor(counter / 0x100000000), false)
    view.setUint32(4, counter >>> 0, false)
    const mac = hmacSha1(secret, message)
    // Dynamic truncation (RFC 4226 §5.3): the low nibble of the last byte picks four bytes, whose top bit is dropped.
    const offset = mac[19]! & 0x0f
    const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!
    return String(binary % 10 ** digits).padStart(digits, '0')
}

/** The time step `nowMs` (milliseconds since the epoch) falls in. */
export function totpStep(nowMs: number): number {
    return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS)
}

/** The code an authenticator app shows at `nowMs` for a base32 secret. Throws on a secret that is not base32. */
export function totpCode(secretBase32: string, nowMs: number): string {
    const secret = base32Decode(secretBase32)
    if (!secret) throw new Error('totpCode: the secret is not base32')
    return hotp(secret, totpStep(nowMs))
}

/** Equality of two equal-length strings that does not stop at the first difference. */
function sameCode(a: string, b: string): boolean {
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return diff === 0
}

export type TotpVerification = { ok: true; step: number } | { ok: false }

/**
 * Whether `code` is the code for `secretBase32` at `nowMs`, or within `window` steps either side of it (default 1: a
 * phone's clock a little off). `step` is the step that matched: store it and pass it back as `afterStep`, so a code at
 * or before it is refused whatever the window says (RFC 6238 §5.2: a code is good once). When a code matches more than
 * one step in the window (about three chances in a million at the default window, one per pair of its three steps) the LATEST counts, so the same code cannot be replayed for
 * its other step. The code is trimmed and must be exactly six digits; every candidate step is compared, in constant
 * time, with no early exit. A secret that is not base32 is `{ ok: false }`, never a throw. A `window` that is not a
 * non-negative integer throws: that is a caller's mistake.
 */
export function verifyTotp(
    secretBase32: string,
    code: string,
    nowMs: number,
    options: { window?: number | undefined; afterStep?: number | undefined } = {},
): TotpVerification {
    const window = options.window ?? 1
    if (!Number.isInteger(window) || window < 0) throw new RangeError(`verifyTotp: bad window ${window}`)
    const candidate = code.trim()
    if (!/^\d{6}$/.test(candidate)) return { ok: false }
    const secret = base32Decode(secretBase32)
    if (!secret) return { ok: false }

    const now = totpStep(nowMs)
    const floor = options.afterStep ?? -1
    let matched = -1
    for (let step = Math.max(0, now - window); step <= now + window; step++) {
        const same = sameCode(hotp(secret, step), candidate)
        if (same && step > floor && step > matched) matched = step
    }
    return matched >= 0 ? { ok: true, step: matched } : { ok: false }
}

/** A new secret: 20 random bytes (the length of SHA-1's output, RFC 4226 §4), as 32 base32 characters. */
export function generateTotpSecret(random: (length: number) => Uint8Array): string {
    const bytes = random(20)
    if (bytes.length !== 20) throw new Error(`generateTotpSecret: the random source gave ${bytes.length} bytes, not 20`)
    return base32Encode(bytes)
}

/** The `otpauth://` URI an authenticator app reads from a QR code: the Key URI Format's TOTP, SHA-1, 6 digits, 30 s. */
export function otpauthUri(input: { issuer: string; account: string; secret: string }): string {
    const issuer = encodeURIComponent(input.issuer)
    const account = encodeURIComponent(input.account)
    const secret = encodeURIComponent(input.secret)
    return (
        `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}` +
        `&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`
    )
}
