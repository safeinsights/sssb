import { emailBrand } from '../brand'
import { EmailButton, EmailFrame, EmailText } from '../layout'

interface InviteEmailLabels {
    preview: string
    heading: string
    body: string
    button: string
    linkFallback: string
}

export interface InviteEmailProps {
    /** All copy arrives pre-localized from the caller's next-intl lookup (`email` namespace) —
     *  templates render outside a request context, so they never call next-intl themselves. */
    labels: InviteEmailLabels
    /** Built by the auth adapter (`createInvite`) for the caller, `sendOrgInvite` (@sssb/kit/server-lib/invite). */
    acceptUrl: string
}

/**
 * Templates are React components (ADR-0011); previewed in Ladle, rendered by
 * packages/kit/src/email/send.ts. `acceptUrl` is the real accept-invitation entrypoint (src/app/[locale]/accept-invite) —
 * the Simulator Mail tab renders this end-to-end (clicks inside the reading pane bridge out to
 * the app's navigation policy; the extracted link rows carry a copy button).
 */
export function InviteEmail({ labels, acceptUrl }: InviteEmailProps) {
    return (
        <EmailFrame preview={labels.preview} heading={labels.heading}>
            <EmailText>{labels.body}</EmailText>
            <EmailButton href={acceptUrl} brand={emailBrand()}>
                {labels.button}
            </EmailButton>
            <EmailText style={{ fontSize: 12, color: '#666666' }}>
                {`${labels.linkFallback} `}
                {acceptUrl}
            </EmailText>
        </EmailFrame>
    )
}
