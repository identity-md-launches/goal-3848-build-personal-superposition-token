// Optional transport for verified place receipt references (bin:zkpack/v1). See docs/transport.md.
// Nothing here opens a connection. A pack conveys no identity, title or permission.

const PACK = 'bin:zkpack/v1'
const WRAPPED = 'bin:zkpack-wrapped/v1'
const PACK_LABEL = new TextEncoder().encode(PACK)
const WRAP_LABEL = new TextEncoder().encode('bin:zkpack-wrap/v1')

/** Hard ceilings. Options may lower slit, slitsPerPlace and budget, never raise them. */
export const LIMITS = Object.freeze({
  slit: 8, slitsPerPlace: 4, budget: 64, places: 64,
  receipts: 3000, gathered: 3000, text: 256, json: 1 << 20
})

function fail(code, message) {
  throw Object.assign(new Error(message), {name: 'PackError', code})
}
const check = (ok, message, code = 'MALFORMED') => { if (!ok) fail(code, message) }

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
// Lone surrogates have no UTF-8 form, so they would change in transit.
const text = x => typeof x === 'string' && x.length > 0 && x.length <= LIMITS.text && !/\p{Surrogate}/u.test(x)
const time = x => x === null || text(x) || (Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER)
const only = (x, keys) => Object.keys(x).every(key => keys.includes(key))

function list(x, name) {
  check(Array.isArray(x), `${name} must be an array`)
  check(x.length <= LIMITS[name], `Too many ${name}`, 'LIMIT')
  return Array.from(x)
}
function receiptList(x) {
  const receipts = list(x, 'receipts')
  check(receipts.every(text), 'Invalid receipt reference')
  return receipts
}
function limit(value, name) {
  if (value === undefined) return LIMITS[name]
  check(Number.isInteger(value) && value >= 1 && value <= LIMITS[name], `${name} must be 1 to ${LIMITS[name]}`, 'LIMIT')
  return value
}

// Validates and copies, so later changes to the caller's object have no effect. Keys are created in sorted order.
// `visits` and `tours` are bookkeeping some other writers add; they are dropped.
function copy(value) {
  check(object(value) && only(value, ['schema', 'holder', 'receipts', 'gathered', 'asked', 'visits', 'tours']), 'Invalid pack')
  const {schema, holder, receipts, gathered, asked} = value
  check(schema === PACK, 'Unknown pack schema')
  check(text(holder), 'Invalid holder label')
  check(Number.isSafeInteger(asked) && asked >= 0, 'Invalid asked count')
  return {
    asked,
    gathered: list(gathered, 'gathered').map(row => {
      check(object(row) && only(row, ['addr', 'place', 'ref', 't']), 'Invalid gathered reference')
      const {addr, place, ref, t = null} = row
      check(text(addr) && text(place) && text(ref) && time(t), 'Invalid gathered reference')
      return {addr, place, ref, t}
    }),
    holder,
    receipts: receiptList(receipts),
    schema: PACK
  }
}

/** A new pack: a holder label and receipt references. Put nothing secret in either. */
export function pack(holder, receipts) {
  return copy({schema: PACK, holder, receipts, gathered: [], asked: 0})
}

function snapshot(entry) {
  try {
    const evidence = structuredClone(entry)
    const {addr, ref, t = null} = evidence
    if (text(addr) && text(ref) && time(t)) return {evidence, addr, ref, t}
    return {addr: text(addr) ? addr : null}
  } catch {
    return {addr: null}
  }
}

/**
 * Read one bounded window of supplied entries and verify each. The last entry is the newest; the window holds the
 * newest entries in array order. An entry is {ref, addr, t?} plus whatever evidence `verify` needs.
 * verify(entry, place) must return, or resolve to, exactly true. Anything else, including a throw, refuses the entry.
 * options: size (1 to 8), offset (newest entries to skip), place (label passed to verify).
 */
export async function slit(entries, verify, {size, offset = 0, place = null} = {}) {
  size = limit(size, 'slit')
  check(Array.isArray(entries), 'Entries must be an array')
  check(typeof verify === 'function', 'A verifier function is required')
  check(Number.isSafeInteger(offset) && offset >= 0, 'Invalid offset')
  const end = Math.max(0, entries.length - offset)
  const rows = Array.from(entries.slice(Math.max(0, end - size), end), snapshot)
  const good = [], refused = []
  for (const {evidence, addr, ref, t} of rows) {
    let reason = 'malformed'
    if (evidence) {
      try {
        reason = await verify(evidence, place) === true ? null : 'not accepted'
      } catch {
        reason = 'verifier failed'
      }
    }
    if (reason) refused.push({addr, reason})
    else good.push({addr, ref, t})
  }
  return {good, refused, read: rows.length}
}

const id = row => JSON.stringify([row.place, row.addr, row.ref])

/** One visit, one slit. Resolves to a new pack; the one passed in is not changed. */
export async function gather(value, place, entries, verify, {size, offset} = {}) {
  const next = copy(value)
  check(text(place), 'Invalid place label')
  size = limit(size, 'slit')
  check(Array.isArray(entries), 'Entries must be an array')
  check(next.gathered.length + Math.min(size, entries.length) <= LIMITS.gathered, 'Too many gathered', 'LIMIT')
  const {good, refused, read} = await slit(entries, verify, {size, offset, place})
  const seen = new Set(next.gathered.map(id))
  let kept = 0
  for (const {addr, ref, t} of good) {
    const row = {addr, place, ref, t}
    if (seen.has(id(row))) continue
    seen.add(id(row))
    next.gathered.push(row)
    kept++
  }
  return {pack: next, read, kept, duplicates: good.length - kept, refused}
}

/**
 * Visit each supplied place in rounds: every place gets one slit before any gets a second, moving from the newest
 * entries to older ones. `places` is a Map or plain object of label to entries. Every entry read counts toward budget.
 */
export async function tour(value, places, verify, options = {}) {
  let next = copy(value)
  const size = limit(options.slit, 'slit')
  const rounds = limit(options.slitsPerPlace, 'slitsPerPlace')
  const budget = limit(options.budget, 'budget')
  check(typeof verify === 'function', 'A verifier function is required')
  check(object(places), 'Places must be a Map or an object')
  const pairs = places instanceof Map ? [...places] : Object.entries(places)
  check(pairs.length <= LIMITS.places, 'Too many places', 'LIMIT')
  const stops = pairs.map(([place, entries]) => {
    check(text(place), 'Invalid place label')
    check(Array.isArray(entries), 'Entries must be an array')
    // Copied before the first await. Malformed entries become null and are refused when read.
    const rows = Array.from(entries.slice(-size * rounds), row => {
      const {addr, evidence} = snapshot(row)
      return evidence ?? {addr}
    })
    return {rows, total: entries.length, result: {place, visits: 0, read: 0, kept: 0, duplicates: 0, refused: []}}
  })
  let read = 0
  for (let round = 0; round < rounds; round++) {
    for (const {rows, result} of stops) {
      if (read === budget || result.read === rows.length) continue
      const visit = await gather(next, result.place, rows, verify,
        {size: Math.min(size, budget - read), offset: result.read})
      next = visit.pack
      read += visit.read
      result.visits++
      result.read += visit.read
      result.kept += visit.kept
      result.duplicates += visit.duplicates
      result.refused.push(...visit.refused)
    }
  }
  return {pack: next, read, budget, places: stops.map(({total, result}) => ({...result, unread: total - result.read}))}
}

/**
 * Show gathered references when `receipts` is the same multiset as the pack's. A display gate, not access control:
 * anyone with an unwrapped pack can read it.
 */
export function home(value, receipts) {
  const own = copy(value)
  const given = receiptList(receipts).sort()
  const held = own.receipts.sort()
  const readable = given.length === held.length && given.every((receipt, i) => receipt === held[i])
  return readable ? {readable, entries: own.gathered, asked: own.asked} : {readable, entries: [], asked: 0}
}

// Wrapping uses only Web Crypto and Compression Streams.

function platform() {
  const subtle = globalThis.crypto?.subtle
  check(subtle && globalThis.CompressionStream && globalThis.DecompressionStream,
    'Wrapping needs Web Crypto and Compression Streams in a secure context', 'UNAVAILABLE')
  return subtle
}
async function attempt(promise, code, message) {
  try {
    return await promise
  } catch (error) {
    if (error?.name === 'PackError') throw error
    if (error?.name === 'NotSupportedError') fail('UNAVAILABLE', 'This platform lacks X25519, HKDF or AES-GCM')
    fail(code, message)
  }
}

function encode(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
function decode(value, min, max, name) {
  check(typeof value === 'string', `Invalid ${name}`)
  check(value.length <= 4 * Math.ceil(max / 3), `${name} is too long`, min === max ? 'MALFORMED' : 'LIMIT')
  let binary
  try { binary = atob(value) } catch { fail('MALFORMED', `Invalid ${name}`) }
  // atob forgives whitespace and missing padding; the format does not.
  check(btoa(binary) === value && binary.length >= min && binary.length <= max, `Invalid ${name}`)
  return Uint8Array.from(binary, c => c.charCodeAt(0))
}

async function pipe(bytes, stream, max) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      reader.cancel().catch(() => {})
      fail('LIMIT', 'Pack is too large')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
  return out
}

const publicKey = (subtle, bytes) =>
  attempt(subtle.importKey('raw', bytes, {name: 'X25519'}, true, []), 'MALFORMED', 'Invalid X25519 public key')

async function wrappingKey(subtle, privateKey, peer, usage) {
  const shared = new Uint8Array(await attempt(
    subtle.deriveBits({name: 'X25519', public: peer}, privateKey, 256), 'MALFORMED', 'X25519 agreement failed'))
  // Web Crypto requires this refusal of low-order points; older engines did not all make it.
  check(shared.some(Boolean), 'X25519 agreement failed')
  const secret = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  shared.fill(0)
  return subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: WRAP_LABEL},
    secret, {name: 'AES-GCM', length: 256}, false, [usage])
}

const gcm = (iv, additionalData) => ({name: 'AES-GCM', iv, additionalData, tagLength: 128})
const x25519 = (key, type) => key?.type === type && key.algorithm?.name === 'X25519'
const BODY_MAX = LIMITS.json + 1024 // room for zlib framing of incompressible text
const SEALED_MAX = BODY_MAX + 28 // nonce and tag

async function seal(action, label) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const body = new Uint8Array(await action(gcm(nonce, label)))
  const out = new Uint8Array(12 + body.length)
  out.set(nonce)
  out.set(body, 12)
  return encode(out)
}
async function sealTo(subtle, peer, json) {
  const eph = await subtle.generateKey({name: 'X25519'}, false, ['deriveBits'])
  const kek = await wrappingKey(subtle, eph.privateKey, peer, 'wrapKey')
  const contentKey = await subtle.generateKey({name: 'AES-GCM', length: 256}, true, ['encrypt'])
  const body = await pipe(json, new CompressionStream('deflate'), BODY_MAX)
  return {
    schema: WRAPPED,
    eph: encode(new Uint8Array(await subtle.exportKey('raw', eph.publicKey))),
    wrapped_key: await seal(algorithm => subtle.wrapKey('raw', contentKey, kek, algorithm), WRAP_LABEL),
    sealed: await seal(algorithm => subtle.encrypt(algorithm, contentKey, body), PACK_LABEL)
  }
}

/** Encrypt to an X25519 public key: a CryptoKey, or the raw 32 bytes in base64. The sender is not authenticated. */
export async function wrap(value, recipient) {
  const json = new TextEncoder().encode(JSON.stringify(copy(value)))
  check(json.length <= LIMITS.json, 'Pack is too large', 'LIMIT')
  const subtle = platform()
  const peer = typeof recipient === 'string' ? await publicKey(subtle, decode(recipient, 32, 32, 'public key')) : recipient
  check(x25519(peer, 'public'), 'Recipient must be an X25519 public key')
  return attempt(sealTo(subtle, peer, json), 'UNAVAILABLE', 'Wrapping failed on this platform')
}

/**
 * Open a wrapped pack with an X25519 private CryptoKey that allows deriveBits. Anyone can wrap to a public key, so
 * the result is the sender's claim: verify its references again before relying on them.
 */
export async function unwrap(wrapped, privateKey) {
  // `primitive` is an unauthenticated note some writers add; it selects nothing.
  check(object(wrapped) && only(wrapped, ['schema', 'eph', 'wrapped_key', 'sealed', 'primitive']), 'Invalid wrapped pack')
  const {schema, eph, wrapped_key, sealed} = wrapped
  check(schema === WRAPPED, 'Unknown wrapped pack schema')
  const ephBytes = decode(eph, 32, 32, 'eph')
  const key = decode(wrapped_key, 60, 60, 'wrapped_key')
  const body = decode(sealed, 28, SEALED_MAX, 'sealed')
  const subtle = platform()
  check(x25519(privateKey, 'private') && privateKey.usages.includes('deriveBits'),
    'An X25519 private CryptoKey with deriveBits is required')
  const kek = await wrappingKey(subtle, privateKey, await publicKey(subtle, ephBytes), 'unwrapKey')
  const closed = 'Wrong recipient or altered pack'
  const contentKey = await attempt(subtle.unwrapKey('raw', key.subarray(12), kek, gcm(key.subarray(0, 12), WRAP_LABEL),
    'AES-GCM', false, ['decrypt']), 'UNOPENED', closed)
  const packed = await attempt(subtle.decrypt(gcm(body.subarray(0, 12), PACK_LABEL), contentKey, body.subarray(12)),
    'UNOPENED', closed)
  let value
  try {
    const json = await pipe(new Uint8Array(packed), new DecompressionStream('deflate'), LIMITS.json)
    value = JSON.parse(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(json))
  } catch (error) {
    if (error?.name === 'PackError') throw error
    fail('MALFORMED', 'Pack content is not zlib-compressed UTF-8 JSON')
  }
  return copy(value)
}
