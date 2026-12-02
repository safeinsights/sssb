import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import {
    PERSONAL_DATA_COPY_EXPIRY_DAYS,
    PERSONAL_DATA_COPY_PREFIX,
} from '../../packages/cdk/src/personal-data-lifecycle.js'

/**
 * Two halves of one promise, in two packages that may not import each other (no SSSB package depends on another):
 * @sssb/cdk's `SssbApp` gives the storage bucket a lifecycle rule that expires everything under `personal-data/` after
 * `PERSONAL_DATA_COPY_EXPIRY_DAYS`, a backstop for a copy of a person's data whose export row a database restore lost
 * (safeinsights/sssb#388); @sssb/kit decides where a copy is stored and how long one lives. The rule must cover every
 * copy, outlast every copy the kit still tracks, and expire nothing else the kit or an app stores: above all not the
 * erasure log, which must outlive every backup.
 */

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DAY_MS = 86_400_000

interface KitKeys {
    PERSONAL_DATA_EXPORT_TTL_MS: number
    PERSONAL_DATA_EXPORT_SETTLE_MS: number
    exportPrefix: (tenantId: string, requestId: string) => string
    ERASURE_LOG_PREFIX: string
    erasureLogObjectKey: (tenantId: string, requestId: string) => string
}

/**
 * The kit's own modules, bundled from source and evaluated: this suite reaches the kit only through its exports map,
 * where these internals are not, and a copy of their values here would hold nothing to anything.
 */
async function kitKeys(): Promise<KitKeys> {
    const result = await build({
        stdin: {
            contents:
                "export { PERSONAL_DATA_EXPORT_TTL_MS, PERSONAL_DATA_EXPORT_SETTLE_MS, exportPrefix } from './packages/kit/src/server-lib/personal-data-export-keys'\n" +
                "export { ERASURE_LOG_PREFIX, erasureLogObjectKey } from './packages/kit/src/server-lib/erasure-log'\n",
            resolveDir: REPO_ROOT,
            loader: 'ts',
        },
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node',
        logLevel: 'silent',
    })
    const module = { exports: {} as KitKeys }
    new Function('module', 'exports', 'require', result.outputFiles[0]!.text)(
        module,
        module.exports,
        createRequire(import.meta.url),
    )
    return module.exports
}

let kit: KitKeys
beforeAll(async () => {
    kit = await kitKeys()
})

const TENANT = '0b6f6a4e-6c1d-4f7e-9a51-2f3c8d9e0a11'
const OTHER = '7d2e4b1a-3c5f-4e6a-8b9c-0d1e2f3a4b5c'

/** Prefixes of keys stored beside the copies, and where each is built: a renamed one fails here, not silently. */
const OTHER_PREFIXES: readonly { prefix: string; builtIn: string; source: string }[] = [
    // A job's result (`exportKeyPrefix`): `exports/<tenant>/<org>/<job>.<ext>`.
    { prefix: 'exports/', builtIn: 'packages/kit/src/core/jobs.ts', source: '`exports/${tenantId}/' },
    // The showcase's attachments: `attachments/<tenant>/<uuid>/<name>`, by its mint route and its seed.
    {
        prefix: 'attachments/',
        builtIn: 'apps/showcase/src/app/api/attachments/route.ts',
        source: '`attachments/${tenantId}/',
    },
    {
        prefix: 'attachments/',
        builtIn: 'apps/showcase/src/app-config/db/seed-rows.ts',
        source: '`attachments/${tenantId}/',
    },
]

describe("the storage bucket's lifecycle rule for copies of personal data (safeinsights/sssb#388)", () => {
    it("expires a copy no sooner than the kit's own life of one, rounded up to whole days", () => {
        expect(PERSONAL_DATA_COPY_EXPIRY_DAYS).toBe(
            Math.ceil((kit.PERSONAL_DATA_EXPORT_TTL_MS + kit.PERSONAL_DATA_EXPORT_SETTLE_MS) / DAY_MS),
        )
        // And still a backstop: the rule is not the copy's life, which the kit ends itself.
        expect(PERSONAL_DATA_COPY_EXPIRY_DAYS * DAY_MS).toBeGreaterThan(kit.PERSONAL_DATA_EXPORT_TTL_MS)
    })

    it('covers every copy the kit stores', () => {
        const copy = `${kit.exportPrefix(TENANT, OTHER)}${OTHER}.zip`
        expect(copy.startsWith(PERSONAL_DATA_COPY_PREFIX)).toBe(true)
    })

    it("cannot match the erasure log's keys, nor any other key stored beside the copies", () => {
        // The log's prefix itself, any entry under it, and the prefix with nothing after it.
        for (const key of [
            kit.ERASURE_LOG_PREFIX,
            kit.erasureLogObjectKey(TENANT, OTHER),
            `${kit.ERASURE_LOG_PREFIX}${TENANT}/`,
        ]) {
            expect(key.startsWith(PERSONAL_DATA_COPY_PREFIX), key).toBe(false)
        }
        // A prefix that covers the log's prefix, or that it covers, could reach the log through any key under it.
        expect(kit.ERASURE_LOG_PREFIX.startsWith(PERSONAL_DATA_COPY_PREFIX)).toBe(false)
        expect(PERSONAL_DATA_COPY_PREFIX.startsWith(kit.ERASURE_LOG_PREFIX)).toBe(false)
        for (const { prefix, builtIn, source } of OTHER_PREFIXES) {
            expect(readFileSync(`${REPO_ROOT}${builtIn}`, 'utf8'), `${builtIn} builds keys under ${prefix}`).toContain(
                source,
            )
            expect(prefix.startsWith(PERSONAL_DATA_COPY_PREFIX), prefix).toBe(false)
            expect(PERSONAL_DATA_COPY_PREFIX.startsWith(prefix), prefix).toBe(false)
        }
    })
})
