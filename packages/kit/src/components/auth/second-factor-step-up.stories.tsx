import { Button, Stack, Text } from '@mantine/core'
import { useState } from 'react'
import type { SecondFactorChallenge } from '../../ports/second-factor'
import { useSecondFactorStepUp } from './second-factor-step-up'

/** The one code the stories accept. */
const ACCEPTED = '123456'

/** A `verify` in memory that asks for a code and takes `123456`. */
const client = {
    verify: async (): Promise<SecondFactorChallenge<void>> => ({
        status: 'confirm',
        needs: ['code'],
        confirm: async (proof) =>
            proof.code === ACCEPTED
                ? { status: 'done', value: undefined }
                : { status: 'refused', reason: 'invalid-code' },
        cancel: () => {},
    }),
}

/** A button whose first call is refused with a step-up (`enrol` as given) and whose retry succeeds. */
function Action({ enrol }: { enrol: boolean }) {
    const { run, dialog } = useSecondFactorStepUp(client, { securityHref: '#security' })
    const [result, setResult] = useState('')
    const [calls, setCalls] = useState(0)
    const act = async () => {
        let made = calls
        const response = await run(async () => {
            made += 1
            setCalls(made)
            return made === 1
                ? Response.json({ error: 'second-factor-step-up', maxAgeMinutes: 10, enrol }, { status: 403 })
                : Response.json({ ok: true })
        })
        setResult(String(response.status))
    }
    return (
        <Stack>
            {/* eslint-disable-next-line sssb/no-jsx-literals -- a story's own control, not product copy */}
            <Button onClick={() => void act()}>Create a token</Button>
            {/* eslint-disable-next-line sssb/no-jsx-literals -- a story's own readout */}
            <Text size="sm">Last answer: {result || 'none'}</Text>
            {dialog}
        </Stack>
    )
}

/** A recent second factor is asked for, then the call is made again (the code is 123456). */
export const AsksForACode = () => <Action enrol={false} />

/** The person has no second factor set up: they are sent to the security page. */
export const SetOneUpFirst = () => <Action enrol={true} />
