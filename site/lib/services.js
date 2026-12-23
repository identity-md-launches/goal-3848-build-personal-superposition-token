// Display only. The caller supplies public JSON and a separate trusted policy.
const unavailable = () => ({ state: 'unavailable' })
const rejected = reason => ({ state: 'unverified', reason })
const verified = fields => ({ state: 'verified', ...fields })
const absent = value => value == null
const address = value => typeof value === 'string' &&
  /^0x[0-9a-f]{40}$/i.test(value) && BigInt(value) !== 0n
const digest = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)
const same = (a, b) => address(a) && address(b) && a.toLowerCase() === b.toLowerCase()
const positive = n => Number.isSafeInteger(n) && n > 0
const matchesIssue = (record, policy) => record.chainId === 11155111 &&
  same(record.contract, policy.contract)

async function authenticate(check, record) {
  if (typeof check !== 'function') return false
  try {
    return await check(structuredClone(record)) === true
  } catch {
    return false
  }
}

async function current(q, policy) {
  if (absent(q)) return unavailable()
  const { source, asset, currency, decimals, amount, timestamp } = q
  const { now, maxAge } = policy
  if (!matchesIssue(q, policy) ||
      typeof source !== 'string' || !source.trim() || source !== policy.source ||
      typeof asset !== 'string' || !asset.trim() || asset !== policy.asset ||
      typeof currency !== 'string' || !/^[A-Z][A-Z0-9]{0,15}$/.test(currency) ||
      currency !== policy.currency || decimals !== policy.decimals ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 255 ||
      typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(amount)) {
    return rejected('invalid-quote')
  }
  if (!positive(now) || !positive(maxAge) || !positive(timestamp) ||
      timestamp > now || now - timestamp > maxAge) return rejected('invalid-time')
  if (!await authenticate(policy.verifyQuote, q)) return rejected('untrusted-quote')
  const digits = amount.padStart(decimals + 1, '0')
  const value = decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits
  return verified({ source, asset, currency, decimals, timestamp, value,
    chainId: q.chainId, contract: q.contract })
}

async function serviceTerms(record, policy) {
  if (absent(record)) return unavailable()
  const { title, text, sha256 } = record
  if (title !== 'EINMESH SERVICE TERMS v1' || typeof text !== 'string' ||
      !text.trim() || !digest(sha256)) return rejected('invalid-terms')
  try {
    const bytes = new TextEncoder().encode(text)
    if (new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) !== text)
      return rejected('invalid-text')
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    const actual = '0x' + Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('')
    if (actual !== sha256.toLowerCase()) return rejected('digest-mismatch')
    const trusted = absent(policy.termsSha256)
      ? await authenticate(policy.verifyTerms, record)
      : digest(policy.termsSha256) && actual === policy.termsSha256.toLowerCase()
    return trusted ? verified({ title, text, sha256: actual }) : rejected('untrusted-terms')
  } catch {
    return rejected('digest-unavailable')
  }
}

async function assertion(kind, record, check, context, terms) {
  if (absent(record)) return unavailable()
  if (!context.claimed || record.kind !== kind || record.chainId !== context.chainId ||
      !same(record.contract, context.contract) || record.tokenId !== context.tokenId ||
      !same(record.owner, context.owner) || record.blockNumber !== context.blockNumber ||
      record.blockHash !== context.blockHash || typeof record[kind] !== 'boolean')
    return rejected('invalid-assertion')
  if (kind === 'accepted' && (terms.state !== 'verified' || record.termsSha256 !== terms.sha256))
    return rejected('unverified-terms')
  return await authenticate(check, record)
    ? verified({ [kind]: record[kind] }) : rejected('untrusted-assertion')
}

async function snapshotView(snapshot, policy, terms) {
  if (absent(snapshot)) return unavailable()
  const { chainId, contract, blockNumber, blockHash, seats } = snapshot
  if (!matchesIssue(snapshot, policy) || !positive(blockNumber) ||
      blockNumber !== policy.blockNumber || !digest(blockHash) || BigInt(blockHash) === 0n ||
      blockHash !== policy.blockHash || !Array.isArray(seats) || seats.length > 3000)
    return rejected('invalid-snapshot')

  const ids = new Set()
  for (const seat of seats) {
    if (!positive(seat?.tokenId) || seat.tokenId > 3000 || !address(seat.owner) ||
        typeof seat.claimed !== 'boolean') return rejected('invalid-seat')
    if (ids.has(seat.tokenId)) return rejected('duplicate-id')
    ids.add(seat.tokenId)
  }
  if (!await authenticate(policy.verifySnapshot, snapshot)) return rejected('untrusted-snapshot')

  const block = { chainId, contract, blockNumber, blockHash }
  const rows = await Promise.all(seats.map(async seat => {
    const { tokenId, owner, claimed } = seat
    const context = { ...block, tokenId, owner, claimed }
    const [consent, provisioning, governance] = await Promise.all([
      assertion('accepted', seat.consent, policy.verifyConsent, context, terms),
      assertion('provisioned', seat.provisioning, policy.verifyProvisioning, context, terms),
      assertion('activated', seat.governance, policy.verifyGovernance, context, terms)
    ])
    return { tokenId, owner, claimed, eligibleVoices: claimed ? 1 : 0,
      consent, provisioning, governance }
  }))
  return verified({ ...block, seats: rows })
}

export async function serviceStatus(evidence = {}, trust = {}) {
  const policy = { ...trust }
  const { quote, terms, snapshot } = structuredClone(evidence ?? {})
  const [price, document] = await Promise.all([current(quote, policy), serviceTerms(terms, policy)])
  const suffix = price.state === 'verified' ? price.value + ' ' + price.currency : 'unavailable'
  return {
    ticker: 'P$T* · $PLACE 1 · $CURRENT ' + suffix,
    alpha: '49% alpha (design intent only)',
    quote: price,
    terms: document,
    snapshot: await snapshotView(snapshot, policy, document)
  }
}
