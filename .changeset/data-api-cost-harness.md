---
'@sssb/kit': minor
---

### A contract test can count what a route costs on the RDS Data API

**Kind.** seam

**Action.** optional

**What changed.** `emulatedDataApi` in `@sssb/kit/testing/contract` runs your app's database behind SSSB's Data API driver, on
real Postgres, and says what a piece of work cost: `{ calls, mostOpen, chain, byKind }`. `chain` is the longest run of calls
made one after the other, which is what a person waits for. A `cold` measure starts with nothing remembered, as a new server does.

**To adopt.** In a contract test file of your own, hand its `db` to the route in place of your app's:

```ts
import { emulatedDataApi } from '@sssb/kit/testing/contract'

const dataApi = emulatedDataApi({ port: portFor('contractPg') })
vi.mock('@sssb/kit/adapters/index', () => ({ db: dataApi.db, auth: { requireUser: async () => user } }))

test('the list costs what it did', async () => {
    const { GET } = await import('../../src/app/api/items/route')
    const { result, cost } = await dataApi.measure(() => GET(request), { cold: true })
    expect(result.status).toBe(200)
    expect(cost.calls).toBe(8)
})
```

**Now deletable.** A counting or delaying wrapper of your own around SSSB's Data API driver or its emulator.
