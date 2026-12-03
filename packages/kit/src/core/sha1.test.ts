import { createHash, createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hmacSha1, sha1 } from './sha1'

/**
 * The pure SHA-1 in sha1.ts can't use node:crypto (it must bundle into the file:// twin), so its correctness is pinned
 * HERE by cross-checking every output against node:crypto, the canonical implementation.
 */
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const bytesOf = (text: string) => new TextEncoder().encode(text)

// Lengths that hit every padding boundary: the 0x80 byte and the 8-byte length need 9 bytes of room in a 64-byte block.
const LENGTHS = [0, 1, 3, 20, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]

describe('sha1 (pure == node:crypto)', () => {
    it('matches the FIPS 180 examples', () => {
        expect(hex(sha1(bytesOf('')))).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709')
        expect(hex(sha1(bytesOf('abc')))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
        expect(hex(sha1(bytesOf('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))).toBe(
            '84983e441c3bd26ebaae4aa1f95129e5e54670f1',
        )
    })

    it.each(LENGTHS)('matches node:crypto for %i bytes', (length) => {
        const message = new Uint8Array(length).map((_, i) => (i * 7 + length) & 0xff)
        expect(hex(sha1(message))).toBe(createHash('sha1').update(message).digest('hex'))
    })

    it('matches node:crypto for random inputs of random lengths', () => {
        for (let i = 0; i < 200; i++) {
            const message = randomBytes(Math.floor(Math.random() * 300))
            expect(hex(sha1(message))).toBe(createHash('sha1').update(message).digest('hex'))
        }
    })
})

describe('hmacSha1 (pure == node:crypto)', () => {
    it('matches RFC 2202 test case 1 and 2', () => {
        expect(hex(hmacSha1(new Uint8Array(20).fill(0x0b), bytesOf('Hi There')))).toBe(
            'b617318655057264e28bc0b6fb378c8ef146be00',
        )
        expect(hex(hmacSha1(bytesOf('Jefe'), bytesOf('what do ya want for nothing?')))).toBe(
            'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79',
        )
    })

    it.each(LENGTHS)('matches node:crypto for a %i byte message', (length) => {
        const key = bytesOf('a-shared-secret')
        const message = new Uint8Array(length).map((_, i) => (i * 13 + 1) & 0xff)
        expect(hex(hmacSha1(key, message))).toBe(createHmac('sha1', key).update(message).digest('hex'))
    })

    it.each([0, 1, 20, 63, 64, 65, 100, 200])('matches node:crypto for a %i byte key', (keyLength) => {
        const key = new Uint8Array(keyLength).map((_, i) => (i * 5 + 3) & 0xff)
        const message = bytesOf('the message')
        expect(hex(hmacSha1(key, message))).toBe(createHmac('sha1', key).update(message).digest('hex'))
    })

    it('matches node:crypto for random keys and messages', () => {
        for (let i = 0; i < 200; i++) {
            const key = randomBytes(Math.floor(Math.random() * 150))
            const message = randomBytes(Math.floor(Math.random() * 300))
            expect(hex(hmacSha1(key, message))).toBe(createHmac('sha1', key).update(message).digest('hex'))
        }
    })
})
