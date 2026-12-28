'use client'

import { Button, Checkbox, SimpleGrid, Stack, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { formatBackupCode } from '../../core/second-factor'
import { CopyButton } from './copy-button'
import { useMainButtonVariant } from '../parts'

/**
 * New backup codes, shown once. Each is set in monospace as `xxxxx-xxxxx`, with a button to copy them all, a plain
 * statement that they are shown once and each works once, and a tick the person gives to say they saved them: Done
 * stays disabled until then. The panel keeps nothing of its own and shows no other copy of the codes; the caller drops
 * them when `onDone` is called, which is the last time anyone sees them.
 */
export function BackupCodesPanel({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
    const t = useTranslations('auth')
    const mainVariant = useMainButtonVariant()
    const [saved, setSaved] = useState(false)
    const formatted = codes.map(formatBackupCode)

    return (
        <Stack>
            <Title order={2} size="h3" tabIndex={-1} data-view-heading>
                {t('securityBackupTitle')}
            </Title>
            <Text size="sm">{t('securityBackupLead')}</Text>
            <SimpleGrid
                component="ul"
                cols={{ base: 1, xs: 2 }}
                aria-label={t('securityBackupListLabel')}
                style={{ listStyle: 'none', padding: 0, margin: 0 }}
                data-testid="security-backup-codes"
            >
                {formatted.map((code, index) => (
                    <Text key={index} component="li" ff="monospace" fz="lg">
                        {code}
                    </Text>
                ))}
            </SimpleGrid>
            <CopyButton text={formatted.join('\n')} label={t('securityCopyAll')} testId="security-copy-codes" />
            <Checkbox
                label={t('securityBackupSaved')}
                checked={saved}
                onChange={(event) => setSaved(event.currentTarget.checked)}
                data-testid="security-backup-saved"
            />
            <Button
                variant={mainVariant}
                disabled={!saved}
                onClick={onDone}
                data-testid="security-done"
                style={{ alignSelf: 'start' }}
            >
                {t('securityDone')}
            </Button>
        </Stack>
    )
}
