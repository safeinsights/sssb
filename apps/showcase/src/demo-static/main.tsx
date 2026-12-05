import '@mantine/core/styles.css'
import '../styles/index.css'

import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import enApp from '../../messages/en.json'
import esApp from '../../messages/es.json'
import { DisplayTimeZoneProvider } from '@sssb/kit/components/time-zone'
import type { Locale } from '@sssb/kit/core/locale'
import { canonicalTimeZone } from '@sssb/kit/core/time-zone'
import { mergeMessages, type MessageTree } from '@sssb/kit/i18n/messages'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import esFramework from '@sssb/kit/i18n/messages/es.json'
import { DEFAULT_TENANT_SLUG, getTenantTheme } from '@sssb/kit/theme'
import { StaticDemoApp } from './app'

// The catalogs are physically split (ADR-0012), so the static shell composes both halves exactly
// like the server's request config does — statically imported here, since a file:// bundle has no
// per-locale chunking to gain from and every byte is inlined anyway.
const MESSAGES: Record<Locale, MessageTree> = {
    en: mergeMessages(enFramework, enApp),
    es: mergeMessages(esFramework, esApp),
}

// The display time zone: with no server, the static demo has the deployment's layer alone, none by default, as in
// `config/params.ts`. `?time-zone=America/Chicago` in the URL sets one, to show what a deployment that sets one is like.
// (Not read from `config/params.ts`: the bundle would then carry every deployment parameter.)
const TIME_ZONE = canonicalTimeZone(new URLSearchParams(window.location.search).get('time-zone'))

function Root() {
    const [locale, setLocale] = useState<Locale>('en')
    return (
        <NextIntlClientProvider
            locale={locale}
            messages={MESSAGES[locale]}
            {...(TIME_ZONE ? { timeZone: TIME_ZONE } : {})}
        >
            <DisplayTimeZoneProvider timeZone={TIME_ZONE}>
                <MantineProvider theme={getTenantTheme(DEFAULT_TENANT_SLUG)}>
                    <StaticDemoApp locale={locale} onLocaleChange={setLocale} />
                </MantineProvider>
            </DisplayTimeZoneProvider>
        </NextIntlClientProvider>
    )
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <Root />
    </StrictMode>,
)
