import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { FRAMEWORK_EXPORT_SECTIONS, type FrameworkExport } from '../db/personal-data-export'
import enFramework from '../i18n/messages/en.json'
import { buildArchive } from './personal-data-archive'

const emptyFramework = (): FrameworkExport => ({
    sections: Object.fromEntries(
        FRAMEWORK_EXPORT_SECTIONS.map((name) => [name, []]),
    ) as unknown as FrameworkExport['sections'],
    teams: new Map(),
})

async function sectionTitle(locale: 'en' | 'es', section: string): Promise<string> {
    const zip = unzipSync(
        await buildArchive({
            locale,
            account: { name: 'Pat', emails: ['pat@example.test'] },
            framework: emptyFramework(),
            app: [],
            contribution: {},
            now: new Date('2026-12-11T00:00:00Z'),
        }),
    )
    return (JSON.parse(strFromU8(zip[`sections/${section}.json`]!)) as { title: string }).title
}

describe("a person's copy of their data", () => {
    it("labels a framework section with the app's override of its title, in each locale", async () => {
        // The fixture's catalog overrides this framework key (test-fixture/messages/*.json).
        expect(await sectionTitle('en', 'notifications')).toBe('Harbor notices')
        expect(await sectionTitle('es', 'notifications')).toBe('Avisos del puerto')
        // A key the app does not override keeps the framework's message.
        expect(await sectionTitle('en', 'agreements')).toBe(enFramework.personalData.sections.agreements.title)
    })
})
