import { describe, expect, it } from 'vitest'
import { registerWebhookEndpoint, type WebhookCardLocator, type WebhookCardPage } from './webhook-card'

/** A card whose picker takes its first `lost` presses before React has hydrated the page: they open nothing. */
function card(lost: number) {
    let presses = 0
    let open = false
    const picked: string[] = []
    const nothing: WebhookCardLocator = {
        click: async () => undefined,
        fill: async () => undefined,
        textContent: async () => ' whsec_once ',
        waitFor: async () => undefined,
    }
    const page: WebhookCardPage = {
        getByTestId: (id) =>
            id === 'webhook-event-kinds'
                ? {
                      ...nothing,
                      click: async () => {
                          presses += 1
                          if (presses > lost) open = !open
                      },
                  }
                : nothing,
        getByRole: (_role, { name }) => ({
            ...nothing,
            click: async () => void picked.push(name),
            waitFor: async () => {
                if (!open) throw new Error(`${name} never showed`)
            },
        }),
        keyboard: { press: async () => void (open = false) },
    }
    return { page, picked, presses: () => presses }
}

describe('registerWebhookEndpoint', () => {
    const input = { url: 'https://hooks.example.test/in', eventKinds: ['docket.filed', 'job.status_changed'] }

    it('presses the picker again while its list stays closed, and once for each kind after that', async () => {
        const { page, picked, presses } = card(2)
        expect(await registerWebhookEndpoint(page, input)).toBe('whsec_once')
        expect(picked).toEqual(input.eventKinds)
        expect(presses()).toBe(4)
    })

    it('says which option never showed, when the list never opens', async () => {
        await expect(registerWebhookEndpoint(card(Infinity).page, input)).rejects.toThrow('docket.filed never showed')
    })
})
