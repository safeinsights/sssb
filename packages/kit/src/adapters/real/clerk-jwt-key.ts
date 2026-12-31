import { createPublicKey } from 'node:crypto'

/**
 * The public keys this deployment pins to verify Clerk's session tokens: `CLERK_JWT_KEY`, one PEM key, or several with
 * commas between them (`<current key>,<new key>`, while the instance switches its signing key), handed to Clerk's
 * middleware as `jwtKey` (./clerk-proxy.ts). Unset or blank, it is `undefined`, and Clerk fetches the keys itself.
 *
 * Each key is an RSA public key in SPKI PEM, its line breaks real, written as `\n` (as a secret store or a one-line
 * value often holds them) or turned into spaces; space around a key is dropped. One key is handed on as a string and
 * several as an array, the two forms Clerk's `jwtKey` documents.
 *
 * What Clerk does with them (@clerk/backend 3.41, `loadVerificationKey` and `hasValidSignature`): it accepts a token
 * that ANY of the keys verifies, passes over an entry it cannot read, and never falls back to fetching. So a bad key
 * alone signs everyone out in silence, and a bad one beside a good one does it later, on the day the instance switches.
 * The whole value is therefore refused as the server loads, and by `sssb check-real-env`, when any entry is:
 * - empty (a trailing comma: often a second key that was meant to be there, from a variable that was not set);
 * - not one whole PEM public key: a private key, the base64 body alone (which Clerk would take, and which leaves this
 *   check less to tell a mistake by), or two keys with no comma between them, of which Clerk reads the first at most;
 * - not RSA, or not of 2048 to 4096 bits. Clerk signs with 2048 or 3072 today, and its middleware reads any size, so
 *   the range leaves room for the next one;
 * - a key listed already (the current key pasted twice, in place of the new one).
 *
 * The error names the entry by its place and never holds any of the value, which may be a private key.
 */
export function clerkJwtKey(value: string | undefined): string | string[] | undefined {
    const text = value?.replace(/\\n/g, '\n').trim()
    if (!text) return undefined
    const entries = text.split(',').map((entry) => entry.trim())
    const bodies = entries.map((entry) => PEM.exec(entry)?.[1]?.replace(/\s/g, ''))
    const problems = entries.flatMap((entry, index) => {
        const first = bodies.indexOf(bodies[index])
        const problem =
            keyProblem(entry, bodies[index]) ?? (first < index ? `is the same key as entry ${first + 1}` : null)
        if (problem === null) return []
        return `${entries.length === 1 ? 'the value' : `entry ${index + 1} of ${entries.length}`} ${problem}`
    })
    if (problems.length > 0) {
        throw new Error(
            `CLERK_JWT_KEY: ${problems.join('; ')}. Set it to the instance's public key from Clerk's dashboard (API keys), ` +
                'in PEM with its BEGIN and END lines, or to two such keys with a comma between them while the instance ' +
                'switches its signing key, or unset it to have Clerk fetch its keys',
        )
    }
    return entries.length === 1 ? entries[0] : entries
}

const BEGIN = '-----BEGIN PUBLIC KEY-----'
const PEM = /^-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----$/
const MIN_BITS = 2048
const MAX_BITS = 4096

/** What is wrong with one entry, given what stands between its BEGIN and END lines, or null. */
function keyProblem(entry: string, body: string | undefined): string | null {
    if (entry === '') return 'is empty'
    if (body === undefined) {
        if (!entry.startsWith(BEGIN)) return `does not start with ${BEGIN}`
        if (entry.includes(BEGIN, BEGIN.length)) return 'holds two keys with no comma between them'
        return 'is not one whole PEM public key, or has something after it'
    }
    const der = Buffer.from(body, 'base64')
    // Buffer skips what is not base64 (padding in the middle, a length no encoding has), where Clerk's decoder fails.
    if (der.toString('base64') !== body) return 'is not valid base64 between its BEGIN and END lines'
    try {
        const { asymmetricKeyType: type, asymmetricKeyDetails: details } = createPublicKey({
            key: der,
            format: 'der',
            type: 'spki',
        })
        if (type !== 'rsa') return 'is not an RSA key'
        const bits = details?.modulusLength ?? 0
        return bits >= MIN_BITS && bits <= MAX_BITS
            ? null
            : `is a key of ${bits} bits, and SSSB takes ${MIN_BITS} to ${MAX_BITS}`
    } catch {
        return 'does not hold a public key that can be read'
    }
}
