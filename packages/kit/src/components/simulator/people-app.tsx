'use client'

import { Group, Stack, Text, UnstyledButton } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { useDisplayTimeZone } from '../time-zone'
import { formatWhen } from './format-when'
import { peopleDimensions } from './people-dimensions'

/** A team the people directory has seen a person in, and when it last recorded them there (an ISO instant). */
export interface PersonSighting {
    orgSlug: string
    at: string
}

export interface Person {
    key: string
    /** null for an invited-but-unregistered person — there's no account yet to hold a name. */
    name: string | null
    email: string
    /** The person's role — rendered only when `orgs` is absent (an app that doesn't populate it). */
    role: string
    /** Every org (product copy: "team") the person belongs to, with their role IN that org. When
     *  present it replaces the single `role` chip — a multi-org person's role differs per org, so one
     *  role alone misstates every membership but the first. The org NAME shows only when the rows span
     *  more than one org (./people-dimensions); in a one-team world each chip is just the role. */
    orgs?: { orgSlug: string; role: string }[]
    tenantSlug: string
    status: 'active' | 'invited'
    hasAccount: boolean
    unreadMail: number
    /** Whether the person has set up an authenticator app: the row then shows its current code (`authenticatorCode`). */
    authenticator?: boolean
    /** Where the people directory has seen them: one line each on the row. Absent or empty shows nothing. */
    lastSeen?: PersonSighting[]
}

/** The panel-wide pill look for tiny metadata chips (org·role/tenant here, the header's invited
 *  badge) — exported so the two stay in lockstep. */
export const chipStyle = {
    border: '1px solid rgba(255,255,255,0.25)',
    borderRadius: 999,
    padding: '1px 8px',
}

/** How often a shown authenticator code is asked for again: well inside the 30 s a code lasts. */
const CODE_REFRESH_MS = 5_000

/**
 * A person's current authenticator code, asked of the host now and every `CODE_REFRESH_MS` while it is shown. Nothing
 * when the host answers none or fails.
 */
function AuthenticatorCode({
    load,
    personKey,
    testId,
}: {
    load: (key: string) => Promise<string | null>
    personKey: string
    testId: string
}) {
    const t = useTranslations('simulator')
    const [code, setCode] = useState<string | null>(null)
    useEffect(() => {
        let live = true
        const refresh = () =>
            load(personKey).then(
                (next) => {
                    if (live) setCode(next)
                },
                () => {
                    if (live) setCode(null)
                },
            )
        void refresh()
        const timer = setInterval(() => void refresh(), CODE_REFRESH_MS)
        return () => {
            live = false
            clearInterval(timer)
        }
    }, [load, personKey])
    if (code === null) return null
    return (
        <Text size="xs" c="gray.0" ff="monospace" style={chipStyle} data-testid={testId}>
            {t('peopleAuthenticatorCode', { code })}
        </Text>
    )
}

/** Router-agnostic People tab (ADR-0006 twin lives in @sssb/kit/demo-static): one row per known person —
 *  seeded/dynamic people AND invited-but-unregistered people alike — current viewpoint
 *  highlighted, click to switch. Invited rows have no name yet, so they show their email as the
 *  label plus an "invited" badge; they're still selectable (as a viewpoint, not a sign-in).
 *
 *  A person with an authenticator app shows the code it would give now, from `authenticatorCode`, which the host
 *  supplies (the server host asks the Simulator's `second-factor/code`; the static demo's host asks its world), so the sign-in's
 *  second step can be walked without a phone. Without it, no code is shown. Pass a stable function (`useCallback`):
 *  a new one asks again at once. */
export function PeopleApp({
    people,
    viewpoint,
    onSelect,
    authenticatorCode,
}: {
    people: Person[]
    viewpoint: string | null
    onSelect: (key: string) => void
    authenticatorCode?: ((key: string) => Promise<string | null>) | undefined
}) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    // Rows carry a persistent border + faint fill so they read as buttons at rest; hover lifts the
    // non-active fill (local state — no global CSS), the active row stays brightest.
    const [hoveredKey, setHoveredKey] = useState<string | null>(null)
    const { showTenant, showOrg } = peopleDimensions(people)
    return (
        <Stack gap={6} data-testid="simulator-people">
            {people.map((person) => {
                const idPart = person.key.replace(/^(person|invited):/, '')
                const active = person.key === viewpoint
                const hovered = person.key === hoveredKey
                const background = active
                    ? 'rgba(255,255,255,0.14)'
                    : hovered
                      ? 'rgba(255,255,255,0.10)'
                      : 'rgba(255,255,255,0.04)'
                return (
                    <UnstyledButton
                        key={person.key}
                        onClick={() => onSelect(person.key)}
                        onMouseEnter={() => setHoveredKey(person.key)}
                        onMouseLeave={() => setHoveredKey((current) => (current === person.key ? null : current))}
                        data-testid={`people-${idPart}`}
                        aria-current={active ? 'true' : undefined}
                        style={{
                            borderRadius: 8,
                            padding: '8px 10px',
                            background,
                            border: active ? '1px solid rgba(255,255,255,0.45)' : '1px solid rgba(255,255,255,0.18)',
                        }}
                    >
                        <Group justify="space-between" wrap="nowrap" gap="xs">
                            <Stack gap={0}>
                                <Text size="sm" fw={600} c="gray.0">
                                    {person.name ?? person.email}
                                </Text>
                                {person.name ? (
                                    <Text size="xs" c="gray.5">
                                        {person.email}
                                    </Text>
                                ) : null}
                                {person.lastSeen?.map((sighting) => {
                                    const when = formatWhen(sighting.at, locale, timeZone)
                                    // "Here" only where the row's one team is the one meant.
                                    const here = !showOrg && person.orgs?.some((o) => o.orgSlug === sighting.orgSlug)
                                    return (
                                        <Text
                                            key={sighting.orgSlug}
                                            size="xs"
                                            c="gray.5"
                                            data-testid={`last-seen-${idPart}-${sighting.orgSlug}`}
                                        >
                                            {here
                                                ? t('peopleLastSeenHere', { when })
                                                : t('peopleLastSeenIn', { org: sighting.orgSlug, when })}
                                        </Text>
                                    )
                                })}
                            </Stack>
                            {/* Wraps: a multi-org person carries one chip per membership, which at the
                                panel's 300px minimum would otherwise squeeze the name column. */}
                            <Group gap={4} wrap="wrap" justify="flex-end">
                                {person.orgs && person.orgs.length > 0 && showOrg ? (
                                    person.orgs.map((org) => (
                                        <Text
                                            key={org.orgSlug}
                                            size="xs"
                                            c="gray.3"
                                            style={chipStyle}
                                            data-testid={`org-chip-${idPart}-${org.orgSlug}`}
                                        >
                                            {t('peopleOrgRole', { org: org.orgSlug, role: org.role })}
                                        </Text>
                                    ))
                                ) : (
                                    <Text size="xs" c="gray.3" style={chipStyle}>
                                        {person.orgs?.[0]?.role ?? person.role}
                                    </Text>
                                )}
                                {showTenant ? (
                                    <Text size="xs" c="gray.3" style={chipStyle} data-testid={`tenant-chip-${idPart}`}>
                                        {person.tenantSlug}
                                    </Text>
                                ) : null}
                                {person.authenticator && authenticatorCode ? (
                                    <AuthenticatorCode
                                        load={authenticatorCode}
                                        personKey={person.key}
                                        testId={`authenticator-code-${idPart}`}
                                    />
                                ) : null}
                                {person.status === 'invited' ? (
                                    <Text size="xs" c="gray.3" style={chipStyle} data-testid="people-invited-badge">
                                        {t('peopleInvitedBadge')}
                                    </Text>
                                ) : null}
                                {person.unreadMail > 0 ? (
                                    <Text
                                        size="xs"
                                        fw={700}
                                        style={{
                                            background: '#c92a2a',
                                            color: '#fff',
                                            borderRadius: 999,
                                            padding: '1px 7px',
                                        }}
                                    >
                                        {person.unreadMail}
                                    </Text>
                                ) : null}
                            </Group>
                        </Group>
                    </UnstyledButton>
                )
            })}
        </Stack>
    )
}
