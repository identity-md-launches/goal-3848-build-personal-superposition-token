import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { serviceStatus } from '../../site/lib/services.js'

// Synthetic offline fixtures only.
const contract = '0x' + 'ab'.repeat(20)
const owner = '0x' + 'cd'.repeat(20)
const previous = '0x' + 'ef'.repeat(20)
const issue = { chainId: 11155111, contract }
const block = { ...issue, blockNumber: 123, blockHash: '0x' + '12'.repeat(32) }
const quote = { ...issue, asset: 'fixture-native', source: 'fixture', amount: '123456789012345678901',
  currency: 'USD', decimals: 4, timestamp: 990 }
const text = 'Test fixture only. Δ\n'
const termsSha256 = '0x' + createHash('sha256').update(text).digest('hex')
const terms = { title: 'EINMESH SERVICE TERMS v1', text, sha256: termsSha256 }
const seat = { tokenId: 1, claimed: true, owner }
const subject = { ...block, tokenId: 1, owner }
const consent = { ...subject, kind: 'accepted', accepted: true, termsSha256 }
const provisioning = { ...subject, kind: 'provisioned', provisioned: true }
const governance = { ...subject, kind: 'activated', activated: true }
const yes = () => true
const policy = { contract, asset: 'fixture-native', source: 'fixture', currency: 'USD', decimals: 4,
  now: 1000, maxAge: 10, termsSha256, blockNumber: 123, blockHash: block.blockHash,
  verifyQuote: yes, verifySnapshot: yes, verifyConsent: yes, verifyProvisioning: yes, verifyGovernance: yes }
const snapshot = { ...block, seats: [seat] }
const emptyTicker = 'P$T* · $PLACE 1 · $CURRENT unavailable'
async function row(extra, overrides = {}, document = terms) {
  const view = await serviceStatus({ terms: document, snapshot: { ...block, seats: [{ ...seat, ...extra }] } },
    { ...policy, ...overrides })
  return view.snapshot.seats[0]
}

test('disabled by default, including self-asserted trust', async () => {
  const empty = await serviceStatus()
  assert.equal(empty.ticker, emptyTicker)
  assert.match(empty.alpha, /49% alpha .*design intent only/)
  const supplied = await serviceStatus({ quote, snapshot, terms, verified: true, trust: policy.contract })
  for (const key of ['quote', 'snapshot', 'terms']) {
    assert.equal(empty[key].state, 'unavailable')
    assert.equal(supplied[key].state, 'unverified')
  }
  assert.equal(supplied.ticker, emptyTicker)
})

test('quote is exact at max age, including fractional and whole units', async () => {
  const view = await serviceStatus({ quote }, policy)
  assert.equal(view.ticker, 'P$T* · $PLACE 1 · $CURRENT 12345678901234567.8901 USD')
  for (const [decimals, value] of [[4, '0.0007'], [0, '7']]) {
    const result = await serviceStatus({ quote: { ...quote, amount: '7', decimals } }, { ...policy, decimals })
    assert.equal(result.quote.value, value)
  }
})

test('reject stale, future, mismatched and malformed quotes without leaking price', async () => {
  for (const patch of [{ timestamp: 989 }, { timestamp: 1001 }, { chainId: 1 }, { contract: owner },
    { asset: 'wrapped' }, { source: 'other' }, { currency: 'ETH' }, { decimals: 3 },
    { amount: '-1' }, { amount: 1 }, { amount: '1e3' },
    ...Object.keys(quote).map(key => ({ [key]: undefined }))]) {
    const view = await serviceStatus({ quote: { ...quote, ...patch } }, policy)
    assert.equal(view.quote.state, 'unverified')
    assert.equal(view.quote.value, undefined)
    assert.equal(view.ticker, emptyTicker)
  }
  for (const patch of [{ now: undefined }, { maxAge: undefined }, { maxAge: -1 }, { verifyQuote: undefined },
    { verifyQuote: () => 'true' }, { verifyQuote: async () => { throw Error() } }]) {
    assert.equal((await serviceStatus({ quote }, { ...policy, ...patch })).ticker, emptyTicker)
  }
})

test('exact UTF-8 digest plus independent pin or verifier, no pin bypass', async () => {
  const state = async (record, trust) => (await serviceStatus({ terms: record }, trust)).terms.state
  assert.equal(await state(terms, policy), 'verified')
  assert.equal(await state(terms, { verifyTerms: yes }), 'verified')
  assert.equal(await state(terms, { termsSha256: block.blockHash, verifyTerms: yes }), 'unverified')
  for (const patch of [{ text: text.trim() }, { sha256: block.blockHash }, { title: 'v2' }])
    assert.equal(await state({ ...terms, ...patch }, policy), 'unverified')
})

test('reject invalid or ambiguous snapshots as a unit', async () => {
  for (const patch of [{ chainId: 1 }, { contract: previous }, { blockHash: termsSha256 },
    { blockNumber: 124 }, { seats: [seat, { ...seat, owner: previous }] },
    ...[{ tokenId: 0 }, { tokenId: 3001 }, { tokenId: '1' }, { claimed: 1 }, { owner: null }]
      .map(change => ({ seats: [{ ...seat, ...change }] }))]) {
    const view = await serviceStatus({ snapshot: { ...snapshot, ...patch } }, policy)
    assert.equal(view.snapshot.state, 'unverified')
    assert.equal(view.snapshot.seats, undefined)
  }
})

test('one eligibility per distinct claimed ID, even for one holder, no implied activation', async () => {
  const seats = [seat, { ...seat, tokenId: 3000 }, { ...seat, tokenId: 2, claimed: false }]
  const view = await serviceStatus({ snapshot: { ...block, seats } }, policy)
  assert.deepEqual(view.snapshot.seats.map(s => s.eligibleVoices), [1, 1, 0])
  for (const s of view.snapshot.seats)
    for (const key of ['consent', 'provisioning', 'governance']) assert.equal(s[key].state, 'unavailable')
  assert.equal((await row({ claimed: false, governance })).governance.state, 'unverified')
})

test('transfer retains eligibility but rejects old holder and cross-block evidence', async () => {
  const old = await row({ owner: previous, consent, provisioning, governance })
  assert.equal(old.owner, previous)
  assert.equal(old.eligibleVoices, 1)
  for (const key of ['consent', 'provisioning', 'governance']) assert.equal(old[key].state, 'unverified')
  for (const patch of [{ blockHash: termsSha256 }, { blockNumber: 122 }, { chainId: 1 },
    { contract: previous }, { tokenId: 2 }, { kind: 'accepted' }])
    assert.equal((await row({ governance: { ...governance, ...patch } })).governance.state, 'unverified')
})

test('separate proofs and explicit negative status', async () => {
  const all = await row({ consent, provisioning, governance })
  assert.deepEqual(all.consent, { state: 'verified', accepted: true })
  assert.deepEqual(all.provisioning, { state: 'verified', provisioned: true })
  assert.deepEqual(all.governance, { state: 'verified', activated: true })
  const partial = await row({ consent, provisioning, governance: { ...governance, activated: false } },
    { verifyProvisioning: () => false }, null)
  assert.equal(partial.consent.state, 'unverified')
  assert.equal(partial.provisioning.state, 'unverified')
  assert.deepEqual(partial.governance, { state: 'verified', activated: false })
  assert.equal((await row({ consent: { ...consent, termsSha256: block.blockHash } })).consent.state, 'unverified')
})

test('async verification isolates inputs and callback mutations', async () => {
  const input = structuredClone({ quote, snapshot })
  const pending = serviceStatus(input, { ...policy, verifySnapshot: async copy => {
    copy.seats[0].owner = previous
    return true
  } })
  input.snapshot.seats[0].claimed = false
  assert.deepEqual((await pending).snapshot.seats[0], await row({}))
})
