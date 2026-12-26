import { EmailFrame, EmailSection, EmailText } from '../layout'

interface DigestEmailLabels {
    preview: string
    heading: string
    intro: string
    /** Already-localized "You have N items." (count interpolated by the caller — the app names them). */
    countLine: string
    recentHeading: string
    /** Shown instead of the recent list when the team has nothing to digest. */
    emptyLine: string
    footer: string
}

export interface DigestEmailProps {
    /** All copy arrives pre-localized from the caller's next-intl lookup (`email` namespace) —
     *  templates render outside a request context, so they never call next-intl themselves. */
    labels: DigestEmailLabels
    /** Recent item snippets — user DATA, not UI copy, so they pass through verbatim. */
    recentTitles: string[]
}

/**
 * The scheduled org digest, previewed in Ladle, rendered by packages/kit/src/email/send.ts. Structurally
 * a sibling of invite-email.tsx: a `labels` bag of pre-localized strings plus structured data (the
 * recent-item snippets). The Simulator Mail tab renders it end-to-end when a schedule fires.
 */
export function DigestEmail({ labels, recentTitles }: DigestEmailProps) {
    return (
        <EmailFrame preview={labels.preview} heading={labels.heading}>
            <EmailText>{labels.intro}</EmailText>
            <EmailText style={{ fontWeight: 600 }}>{labels.countLine}</EmailText>
            {recentTitles.length > 0 ? (
                <EmailSection>
                    <EmailText style={{ fontWeight: 600, marginBottom: 4 }} margins={{ marginTop: '16px' }}>
                        {labels.recentHeading}
                    </EmailText>
                    {recentTitles.map((title, index) => (
                        <EmailText
                            // Snippets can repeat, so index-suffix the key (order is stable).
                            key={`${index}-${title}`}
                            style={{ margin: '2px 0', color: '#333333' }}
                            margins={{ marginTop: '2px', marginRight: '0', marginBottom: '2px', marginLeft: '0' }}
                        >
                            {`• ${title}`}
                        </EmailText>
                    ))}
                </EmailSection>
            ) : (
                <EmailText style={{ color: '#666666' }}>{labels.emptyLine}</EmailText>
            )}
            <EmailText style={{ fontSize: 12, color: '#666666' }}>{labels.footer}</EmailText>
        </EmailFrame>
    )
}
