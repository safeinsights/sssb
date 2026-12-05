'use client'

import { Button, Card, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import type { PersonalDataSelfView } from '../../core/personal-data-view'
import { formatDay } from './shared'
import { useDisplayTimeZone } from '../time-zone'

/**
 * The "Your data" section of the profile: ask for a copy of your data and download it, or ask to be erased.
 * Router-agnostic (no fetch, no navigation): the glue owns the requests and the download route, and hands back a
 * new `view` when one succeeded. A callback that rejects means the server refused; the section then says so and
 * keeps what it holds (the open confirm box, the typed address). Only UI state lives here. Each part shows only if
 * the app offers it, and the whole section is absent when neither is.
 */
export function YourDataSection({
    view,
    onRequestExport,
    onDownload,
    onRequestErase,
    onCancelErase,
}: {
    view: PersonalDataSelfView
    onRequestExport: () => Promise<void>
    /** Fetches the copy. A rejection shows the section's error, as a refused request does. */
    onDownload: () => void | Promise<void>
    onRequestErase: (confirmEmail: string) => Promise<void>
    onCancelErase: () => Promise<void>
}) {
    const t = useTranslations('yourData')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const [confirmOpen, setConfirmOpen] = useState(false)
    const [typed, setTyped] = useState('')
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)

    const offersExport = view.offers.export
    const offersErase = view.offers.erase !== 'none'
    if (!offersExport && !offersErase) return null

    /** Run a callback: one at a time, the error cleared when it starts and set when the server refuses. */
    async function run(action: () => Promise<void>, onDone?: () => void) {
        setBusy(true)
        setFailed(false)
        try {
            await action()
            onDone?.()
        } catch {
            setFailed(true)
        } finally {
            setBusy(false)
        }
    }

    const exp = view.export
    const erase = view.erase
    // An open erasure refuses a new copy on the server (409); the screen does not offer one, and says why.
    const erasing = erase !== null
    const canConfirm = typed.trim().toLowerCase() === view.email.trim().toLowerCase()

    return (
        <Card withBorder padding="lg" radius="md" data-testid="your-data">
            <Title order={2} size="h3" mb="md">
                {t('title')}
            </Title>
            <Stack gap="lg">
                {offersExport ? (
                    <Stack gap="xs" data-testid="your-data-export">
                        <Title order={3} size="h4">
                            {t('exportHeading')}
                        </Title>
                        {erasing && (exp === null || exp.state === 'expired' || exp.state === 'cancelled') ? (
                            <Text size="sm" c="gray.7" data-testid="your-data-export-erasing">
                                {t('exportErasing')}
                            </Text>
                        ) : null}
                        {!erasing && (exp === null || exp.state === 'expired' || exp.state === 'cancelled') ? (
                            <>
                                <Text size="sm" c="gray.7">
                                    {t('exportHint')}
                                </Text>
                                <RequestCopyButton
                                    label={t('exportRequest')}
                                    busy={busy}
                                    onClick={() => void run(onRequestExport)}
                                />
                            </>
                        ) : null}
                        {exp?.state === 'requested' || exp?.state === 'running' ? (
                            <Text
                                size="sm"
                                data-testid="your-data-export-status"
                                data-state={exp.state}
                                aria-live="polite"
                            >
                                {t('exportPreparing')}
                            </Text>
                        ) : null}
                        {exp?.state === 'done' ? (
                            <>
                                <Text
                                    size="sm"
                                    data-testid="your-data-export-status"
                                    data-state="done"
                                    aria-live="polite"
                                >
                                    {t('exportReady', {
                                        expiresAt:
                                            exp.expiresAt === null ? '' : formatDay(exp.expiresAt, locale, timeZone),
                                    })}
                                </Text>
                                <Group>
                                    <Button
                                        variant="light"
                                        data-testid="your-data-export-download"
                                        disabled={busy}
                                        onClick={() => void run(async () => void (await onDownload()))}
                                    >
                                        {t('exportDownload')}
                                    </Button>
                                </Group>
                            </>
                        ) : null}
                        {exp?.state === 'blocked' ? (
                            <>
                                <Text
                                    size="sm"
                                    data-testid="your-data-export-status"
                                    data-state="blocked"
                                    aria-live="polite"
                                >
                                    {t('exportBlocked')}
                                    {exp.tooLarge ? ` ${t('exportTooLarge')}` : ''}
                                </Text>
                                {erasing ? (
                                    <Text size="sm" c="gray.7" data-testid="your-data-export-erasing">
                                        {t('exportErasing')}
                                    </Text>
                                ) : (
                                    <RequestCopyButton
                                        label={t('exportRequest')}
                                        busy={busy}
                                        onClick={() => void run(onRequestExport)}
                                    />
                                )}
                            </>
                        ) : null}
                    </Stack>
                ) : null}

                {offersErase ? (
                    <Stack gap="xs" data-testid="your-data-erase">
                        <Title order={3} size="h4">
                            {t('eraseHeading')}
                        </Title>
                        {erase === null ? (
                            confirmOpen ? (
                                <Stack gap="xs" data-testid="your-data-erase-confirm">
                                    <Text size="sm">
                                        {view.offers.erase === 'request'
                                            ? t('eraseExplainRequest')
                                            : t('eraseExplainImmediate', { holdDays: view.offers.holdDays })}
                                    </Text>
                                    <Text size="sm">{t('eraseKeeps')}</Text>
                                    <Text size="sm" fw={600}>
                                        {t('eraseIrreversible')}
                                    </Text>
                                    <TextInput
                                        label={t('eraseConfirmLabel', { email: view.email })}
                                        value={typed}
                                        onChange={(event) => setTyped(event.currentTarget.value)}
                                        autoComplete="off"
                                        data-testid="your-data-erase-confirm-input"
                                    />
                                    <Group>
                                        <Button
                                            color="red"
                                            disabled={!canConfirm || busy}
                                            data-testid="your-data-erase-submit"
                                            onClick={() =>
                                                void run(
                                                    () => onRequestErase(typed),
                                                    // Closed again once asked: if the erasure later leaves the view (an
                                                    // operator cancels it), the opener comes back, not a typed address.
                                                    () => {
                                                        setConfirmOpen(false)
                                                        setTyped('')
                                                    },
                                                )
                                            }
                                        >
                                            {t('eraseSubmit')}
                                        </Button>
                                        <Button
                                            variant="subtle"
                                            color="gray"
                                            disabled={busy}
                                            data-testid="your-data-erase-dismiss"
                                            onClick={() => {
                                                setConfirmOpen(false)
                                                setTyped('')
                                                setFailed(false)
                                            }}
                                        >
                                            {t('eraseDismiss')}
                                        </Button>
                                    </Group>
                                </Stack>
                            ) : (
                                <Group>
                                    <Button
                                        variant="outline"
                                        color="red"
                                        data-testid="your-data-erase-open"
                                        onClick={() => setConfirmOpen(true)}
                                    >
                                        {t('eraseOpen')}
                                    </Button>
                                </Group>
                            )
                        ) : (
                            <>
                                <Text
                                    size="sm"
                                    data-testid="your-data-erase-status"
                                    data-state={erase.state}
                                    aria-live="polite"
                                >
                                    {erase.state === 'requested' ? t('eraseStatusRequested') : null}
                                    {erase.state === 'held'
                                        ? t('eraseStatusHeld', {
                                              holdUntil:
                                                  erase.holdUntil === null
                                                      ? ''
                                                      : formatDay(erase.holdUntil, locale, timeZone),
                                          })
                                        : null}
                                    {erase.state === 'paused' ? t('eraseStatusPaused') : null}
                                    {erase.state === 'running' || erase.state === 'settling'
                                        ? t('eraseStatusRunning')
                                        : null}
                                    {erase.state === 'blocked' ? t('eraseStatusBlocked') : null}
                                </Text>
                                {erase.canCancel ? (
                                    <Group>
                                        <Button
                                            variant="default"
                                            disabled={busy}
                                            data-testid="your-data-erase-cancel"
                                            onClick={() =>
                                                void run(onCancelErase, () => {
                                                    setConfirmOpen(false)
                                                    setTyped('')
                                                })
                                            }
                                        >
                                            {t('eraseCancel')}
                                        </Button>
                                    </Group>
                                ) : null}
                            </>
                        )}
                    </Stack>
                ) : null}

                {failed ? (
                    <Text role="alert" c="red.8" size="sm" data-testid="personal-data-error">
                        {t('error')}
                    </Text>
                ) : null}
            </Stack>
        </Card>
    )
}

function RequestCopyButton({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
    return (
        <Group>
            <Button variant="light" disabled={busy} data-testid="your-data-export-request" onClick={onClick}>
                {label}
            </Button>
        </Group>
    )
}
