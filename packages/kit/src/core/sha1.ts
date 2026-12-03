/**
 * SHA-1 (FIPS 180-4) and HMAC-SHA1 (RFC 2104) — PURE, ISOMORPHIC TypeScript (ADR-0006, lint-enforced): no framework,
 * no `node:crypto`, no `crypto.subtle`. It exists for ./totp.ts alone, because RFC 6238's one universally supported
 * algorithm is HMAC-SHA1, and for the same reason ./webhook-hmac.ts is plain TypeScript: the SAME code must run on the
 * server (the fake adapter) and inside the `file://` static demo, where Web Crypto is async and not a reliable secure
 * context. SHA-1 is used here only as the HMAC's inner function, as RFC 6238 says, never to hash a password or sign a
 * document. INTERNAL: no `exports` entry; importers reach it through `@sssb/kit/core/totp`. SEAM-FREE (it imports
 * nothing), so `@sssb/kit/testing/e2e` can ship it to Playwright specs.
 *
 * Correctness is pinned by `sha1.test.ts`, which cross-checks every output against `node:crypto`.
 */

const SHA1_BLOCK_BYTES = 64

function rotl(x: number, n: number): number {
    return (x << n) | (x >>> (32 - n))
}

/** The 20-byte SHA-1 digest of `message`. */
export function sha1(message: Uint8Array): Uint8Array {
    const h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0])

    // Pad: 0x80, zeros, then the 64-bit big-endian bit length, to a multiple of 64 bytes.
    const bitLen = message.length * 8
    const paddedLen = (((message.length + 8) >> 6) + 1) << 6
    const padded = new Uint8Array(paddedLen)
    padded.set(message)
    padded[message.length] = 0x80
    const dv = new DataView(padded.buffer)
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false)
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)

    const w = new Uint32Array(80)
    for (let offset = 0; offset < paddedLen; offset += SHA1_BLOCK_BYTES) {
        for (let i = 0; i < 16; i++) w[i] = dv.getUint32(offset + i * 4, false)
        for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1)

        let a = h[0]!
        let b = h[1]!
        let c = h[2]!
        let d = h[3]!
        let e = h[4]!
        for (let i = 0; i < 80; i++) {
            let f: number
            let k: number
            if (i < 20) {
                f = (b & c) | (~b & d)
                k = 0x5a827999
            } else if (i < 40) {
                f = b ^ c ^ d
                k = 0x6ed9eba1
            } else if (i < 60) {
                f = (b & c) | (b & d) | (c & d)
                k = 0x8f1bbcdc
            } else {
                f = b ^ c ^ d
                k = 0xca62c1d6
            }
            const temp = (rotl(a, 5) + f + e + k + w[i]!) >>> 0
            e = d
            d = c
            c = rotl(b, 30) >>> 0
            b = a
            a = temp
        }
        h[0] = (h[0]! + a) >>> 0
        h[1] = (h[1]! + b) >>> 0
        h[2] = (h[2]! + c) >>> 0
        h[3] = (h[3]! + d) >>> 0
        h[4] = (h[4]! + e) >>> 0
    }

    const out = new Uint8Array(20)
    const outView = new DataView(out.buffer)
    for (let i = 0; i < 5; i++) outView.setUint32(i * 4, h[i]!, false)
    return out
}

/** HMAC-SHA1 (RFC 2104) of `message` under `key`: a key longer than the 64-byte block is hashed first. */
export function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
    const normKey = key.length > SHA1_BLOCK_BYTES ? sha1(key) : key
    const block = new Uint8Array(SHA1_BLOCK_BYTES)
    block.set(normKey)

    const inner = new Uint8Array(SHA1_BLOCK_BYTES + message.length)
    const outer = new Uint8Array(SHA1_BLOCK_BYTES + 20)
    for (let i = 0; i < SHA1_BLOCK_BYTES; i++) {
        inner[i] = block[i]! ^ 0x36
        outer[i] = block[i]! ^ 0x5c
    }
    inner.set(message, SHA1_BLOCK_BYTES)
    outer.set(sha1(inner), SHA1_BLOCK_BYTES)
    return sha1(outer)
}
