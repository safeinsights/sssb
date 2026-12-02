'use client'

import { Button, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'

/**
 * A button that puts `text` on the clipboard and says, in a status region, whether it went. `label` is the button's
 * words (already translated by the caller). `text` goes nowhere else: no log, no request, no URL.
 */
export function CopyButton({ text, label, testId }: { text: string; label: string; testId?: string }) {
    const t = useTranslations('auth')
    const [result, setResult] = useState<'copied' | 'failed' | null>(null)

    async function copy() {
        try {
            await navigator.clipboard.writeText(text)
            setResult('copied')
        } catch {
            // No clipboard in this context, or the person refused it: said below, as copying that did not work.
            setResult('failed')
        }
    }

    return (
        <>
            <Button variant="default" onClick={() => void copy()} data-testid={testId}>
                {label}
            </Button>
            <Text role="status" size="sm" c="gray.7">
                {result === null ? null : t(result === 'copied' ? 'securityCopied' : 'securityCopyFailed')}
            </Text>
        </>
    )
}
