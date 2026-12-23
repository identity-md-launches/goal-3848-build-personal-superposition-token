import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import * as nc from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import zlib from 'node:zlib'
import {LIMITS, gather, home, pack, slit, tour, unwrap, wrap} from '../../site/lib/pack.js'

const {subtle} = globalThis.crypto
const digest = n => '0x' + nc.createHash('sha256').update(String(n)).digest('hex')
const entry = (n, ok = true) => ({ref: digest(n), addr: 'place:' + n, t: n, ok})
const entries = (count, from = 0) => Array.from({length: count}, (_, i) => entry(from + i))
const accept = e => e.ok === true
const code = expected => error => error.name === 'PackError' && error.code === expected
const keys = () => subtle.generateKey({name: 'X25519'}, true, ['deriveBits'])
const rawPublic = async pair => Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64')
async function sample() {
  const p = pack('é holder 🪁', [digest('a'), digest('b')])
  return (await gather(p, 'place-1', entries(3), accept)).pack
}

// A second reading of the format over node:crypto and node:zlib, sharing no code with the module.
const LABEL = {pack: Buffer.from('bin:zkpack/v1'), wrap: Buffer.from('bin:zkpack-wrap/v1')}
function sealGcm(key, body, label) {
  const nonce = nc.randomBytes(12)
  const cipher = nc.createCipheriv('aes-256-gcm', key, nonce).setAAD(label)
  return Buffer.concat([nonce, cipher.update(body), cipher.final(), cipher.getAuthTag()]).toString('base64')
}
function openGcm(key, blob, label) {
  const raw = Buffer.from(blob, 'base64')
  const d = nc.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)).setAAD(label).setAuthTag(raw.subarray(-16))
  return Buffer.concat([d.update(raw.subarray(12, -16)), d.final()])
}
const kekOf = (privateKey, publicKey) => Buffer.from(nc.hkdfSync('sha256',
  nc.diffieHellman({privateKey, publicKey}), Buffer.alloc(0), LABEL.wrap, 32))
const nodePublic = b64 => nc.createPublicKey({format: 'jwk',
  key: {kty: 'OKP', crv: 'X25519', x: Buffer.from(b64, 'base64').toString('base64url')}})
function nodeWrap(compressed, publicB64, labels = LABEL) {
  const eph = nc.generateKeyPairSync('x25519')
  const contentKey = nc.randomBytes(32)
  return {
    schema: 'bin:zkpack-wrapped/v1',
    eph: Buffer.from(eph.publicKey.export({format: 'jwk'}).x, 'base64url').toString('base64'),
    wrapped_key: sealGcm(kekOf(eph.privateKey, nodePublic(publicB64)), contentKey, labels.wrap),
    sealed: sealGcm(contentKey, compressed, labels.pack)
  }
}
const nodeWrapJson = (value, pub) => nodeWrap(zlib.deflateSync(JSON.stringify(value)), pub)

test('pack holds only the documented fields and copies its input', () => {
  const receipts = [digest(1)]
  const p = pack('me', receipts)
  receipts.push('later')
  assert.deepEqual(p, {schema: 'bin:zkpack/v1', holder: 'me', receipts: [digest(1)], gathered: [], asked: 0})
})

test('pack refuses malformed or oversized input', () => {
  for (const holder of [undefined, null, '', 1, 'x'.repeat(LIMITS.text + 1), '\ud800']) {
    assert.throws(() => pack(holder, []), code('MALFORMED'))
  }
  for (const receipts of [undefined, 'abc', {}, [1], [''], [null], Array(1)]) {
    assert.throws(() => pack('me', receipts), code('MALFORMED'))
  }
  assert.throws(() => pack('me', Array(LIMITS.receipts + 1).fill('x')), code('LIMIT'))
})

test('slit reads at most eight of the newest entries, and callers can only lower that', async () => {
  let calls = 0
  const r = await slit(entries(1000), e => { calls++; return accept(e) })
  assert.equal(calls, 8)
  assert.deepEqual(r.good.map(x => x.t), [992, 993, 994, 995, 996, 997, 998, 999])
  assert.equal((await slit(entries(20), accept, {size: 3, offset: 18})).read, 2)
  assert.equal((await slit(entries(2), accept, {offset: 2})).read, 0)
  for (const size of [0, -1, 9, 1.5, NaN, Infinity, '8', null]) {
    await assert.rejects(slit(entries(9), accept, {size}), code('LIMIT'))
  }
  for (const offset of [-1, 0.5, NaN]) await assert.rejects(slit([], accept, {offset}), code('MALFORMED'))
})

test('only exactly true from the verifier keeps a reference', async () => {
  for (const answer of [false, undefined, null, 1, 'true', {}, [true]]) {
    const r = await gather(pack('me', []), 'p', [entry(1)], () => answer)
    assert.deepEqual([r.kept, r.pack.gathered, r.refused], [0, [], [{addr: 'place:1', reason: 'not accepted'}]])
  }
  for (const bad of [() => { throw new Error('x') }, async () => { throw new Error('x') }]) {
    const r = await gather(pack('me', []), 'p', [entry(1)], bad)
    assert.deepEqual([r.kept, r.refused[0].reason], [0, 'verifier failed'])
  }
  assert.equal((await gather(pack('me', []), 'p', [entry(1)], async () => true)).kept, 1)
  await assert.rejects(gather(pack('me', []), 'p', [entry(1)]), code('MALFORMED'))
})

test('malformed entries are refused without reaching the verifier', async () => {
  const good = entry(1)
  const bad = [null, 5, {}, {...good, ref: ''}, {...good, addr: 7}, {...good, t: NaN}, {...good, fn() {}}]
  const verify = e => { assert.equal(e.ref, good.ref); return true }
  const expected = [null, null, null, 'place:1', null, 'place:1', null].map(addr => ({addr, reason: 'malformed'}))
  const r = await slit([...bad, good], verify)
  assert.equal(r.good.length, 1)
  assert.deepEqual(r.refused, expected)
  assert.deepEqual((await tour(pack('me', []), {p: [...bad, good]}, verify)).places[0].refused, expected)
})

test('gather keeps references only, removes repeats and leaves its input alone', async () => {
  const p = pack('me', [])
  const evidence = {...entry(1), text: 'private evidence'}
  const seen = []
  const first = await gather(p, 'place-1', [evidence, evidence], (e, place) => { seen.push([e.text, place]); return true })
  assert.deepEqual(seen, Array(2).fill(['private evidence', 'place-1']))
  assert.deepEqual(first.pack.gathered, [{addr: 'place:1', place: 'place-1', ref: digest(1), t: 1}])
  assert.deepEqual([first.read, first.kept, first.duplicates], [2, 1, 1])
  assert.deepEqual(p.gathered, [])
  assert.equal((await gather(first.pack, 'place-2', [evidence], () => true)).kept, 1)
})

test('changing entries or the pack during verification has no effect', async () => {
  const p = pack('me', [])
  const list = [entry(1), entry(2)]
  const r = await gather(p, 'p', list, async e => {
    list[0].ref = list[1].ref = e.ref = 'swapped'
    p.holder = 'swapped'
    return true
  })
  assert.deepEqual([r.pack.holder, ...r.pack.gathered.map(x => x.ref)], ['me', digest(1), digest(2)])
  const later = {a: entries(1), b: [entry(2)]}
  const t = await tour(pack('me', []), later, async () => { later.b[0].ref = 'swapped'; return true })
  assert.equal(t.pack.gathered[1].ref, digest(2))
})

test('a full pack refuses more before verifying', async () => {
  const p = pack('me', [])
  p.gathered = Array.from({length: LIMITS.gathered}, (_, i) => ({addr: 'a', place: 'p', ref: 'r' + i, t: null}))
  await assert.rejects(gather(p, 'p', [entry(1)], () => assert.fail('called')), code('LIMIT'))
})

test('tour goes round by round, moves to older entries and stops at its limits', async () => {
  const order = []
  const verify = (e, place) => { order.push(place + e.t); return accept(e) }
  const small = await tour(pack('me', []), new Map([['a', entries(5)], ['b', entries(3)]]), verify, {slit: 2, slitsPerPlace: 2})
  assert.deepEqual(order, ['a3', 'a4', 'b1', 'b2', 'a1', 'a2', 'b0'])
  assert.deepEqual(small.places.map(({visits, read, kept, unread}) => [visits, read, kept, unread]), [[2, 4, 4, 1], [2, 3, 3, 0]])

  let calls = 0
  const places = Object.fromEntries(['a', 'b', 'c'].map((x, i) => [x, entries(100, i * 100)]))
  const full = await tour(pack('me', []), places, () => { calls++; return true })
  assert.deepEqual([calls, full.read, full.budget, full.pack.gathered.length], [64, 64, 64, 64])
  assert.deepEqual(full.places.map(x => x.read), [24, 24, 16])
  const one = await tour(pack('me', []), {a: entries(100)}, accept)
  assert.deepEqual([one.read, one.places[0].visits, one.places[0].unread], [32, 4, 68])
  assert.equal((await tour(pack('me', []), places, accept, {budget: 11})).read, 11)
})

test('refused entries count toward the tour, and limits cannot be raised', async () => {
  const bad = Array.from({length: 40}, (_, i) => i % 2 ? null : entry(i, false))
  const r = await tour(pack('me', []), {a: bad, b: bad, c: bad}, accept)
  assert.deepEqual([r.read, r.pack.gathered.length], [64, 0])
  assert.equal(r.places.reduce((n, x) => n + x.refused.length, 0), 64)
  for (const options of [{slit: 9}, {slitsPerPlace: 5}, {budget: 65}, {budget: 0}]) {
    await assert.rejects(tour(pack('me', []), {}, accept, options), code('LIMIT'))
  }
  const many = Object.fromEntries(Array.from({length: 65}, (_, i) => ['p' + i, []]))
  await assert.rejects(tour(pack('me', []), many, accept), code('LIMIT'))
  for (const places of [null, [], {a: 'x'}, {'': []}]) {
    await assert.rejects(tour(pack('me', []), places, accept), code('MALFORMED'))
  }
})

test('home compares receipts as a multiset', async () => {
  const p = (await gather(pack('me', ['a', 'a', 'b']), 'p', [entry(1)], accept)).pack
  assert.deepEqual(home(p, ['b', 'a', 'a']), {readable: true, entries: p.gathered, asked: 0})
  for (const wrong of [['a', 'b'], ['a', 'b', 'b'], ['a', 'a', 'b', 'b'], ['a', 'a', 'B'], []]) {
    assert.deepEqual(home(p, wrong), {readable: false, entries: [], asked: 0})
  }
  assert.deepEqual(p.receipts, ['a', 'a', 'b'])
  assert.throws(() => home(p, 'aab'), code('MALFORMED'))
})

test('wrap and unwrap round trip, with a base64 or CryptoKey recipient', async () => {
  const pair = await keys()
  const p = await sample()
  for (const recipient of [pair.publicKey, await rawPublic(pair)]) {
    const w = JSON.parse(JSON.stringify(await wrap(p, recipient)))
    assert.deepEqual(Object.keys(w).sort(), ['eph', 'schema', 'sealed', 'wrapped_key'])
    assert.deepEqual(await unwrap(w, pair.privateKey), p)
  }
  const a = await wrap(p, pair.publicKey), b = await wrap(p, pair.publicKey)
  for (const field of ['eph', 'wrapped_key', 'sealed']) {
    assert.notEqual(a[field].slice(0, 16), b[field].slice(0, 16)) // fresh key and nonces
  }
})

test('a pack of the maximum counts round trips', async () => {
  const pair = await keys()
  const p = pack('me', Array.from({length: LIMITS.receipts}, (_, i) => digest(i)))
  p.gathered = Array.from({length: LIMITS.gathered}, (_, i) => ({addr: 'place:' + i, place: 'p', ref: digest(i), t: i}))
  assert.deepEqual(await unwrap(await wrap(p, pair.publicKey), pair.privateKey), p)
})

test('node:crypto opens what the module wraps: exact JSON, labels and layout', async () => {
  const pair = nc.generateKeyPairSync('x25519')
  const pub = Buffer.from(pair.publicKey.export({format: 'jwk'}).x, 'base64url').toString('base64')
  const p = await sample()
  const w = await wrap(p, pub)
  const contentKey = openGcm(kekOf(pair.privateKey, nodePublic(w.eph)), w.wrapped_key, LABEL.wrap)
  assert.equal(contentKey.length, 32)
  const json = zlib.inflateSync(openGcm(contentKey, w.sealed, LABEL.pack)).toString('utf8')
  assert.equal(json, '{"asked":0,"gathered":[' + p.gathered.map(g =>
    `{"addr":"${g.addr}","place":"place-1","ref":"${g.ref}","t":${g.t}}`).join() +
    `],"holder":"é holder 🪁","receipts":["${digest('a')}","${digest('b')}"],"schema":"bin:zkpack/v1"}`)
})

test('the module opens what node:crypto wraps, and drops visits and tours', async () => {
  const pair = await keys()
  const p = await sample()
  const w = nodeWrapJson({...p, visits: [{place: 'x'}], tours: []}, await rawPublic(pair))
  assert.deepEqual(await unwrap({...w, primitive: 'note'}, pair.privateKey), p)
})

const python = spawnSync('python3', ['-I', '-B', '-c', 'import cryptography'])
test('Python cryptography interoperates in both directions',
  {skip: python.status !== 0 && 'python3 with the cryptography package is not installed'}, async () => {
    const run = request => {
      const r = spawnSync('python3', ['-I', '-B', fileURLToPath(new URL('peer.py', import.meta.url))],
        {input: JSON.stringify(request), encoding: 'utf8'})
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout)
    }
    const pair = await keys()
    const p = await sample()
    assert.deepEqual(await unwrap(run({op: 'wrap', pack: p, pub: await rawPublic(pair)}), pair.privateKey), p)
    const {d} = await subtle.exportKey('jwk', pair.privateKey)
    const priv = Buffer.from(d, 'base64url').toString('base64')
    assert.deepEqual(run({op: 'unwrap', wrapped: await wrap(p, pair.publicKey), priv}), p)
  })

test('a wrong recipient, a changed byte or swapped parts do not open', async () => {
  const pair = await keys()
  const w = await wrap(await sample(), pair.publicKey)
  const other = await wrap(await sample(), pair.publicKey)
  await assert.rejects(unwrap(w, (await keys()).privateKey), code('UNOPENED'))
  for (const field of ['eph', 'wrapped_key', 'sealed']) {
    const size = Buffer.from(w[field], 'base64').length
    for (const at of [0, 11, 12, size - 1]) {
      const raw = Buffer.from(w[field], 'base64')
      raw[at] ^= 1
      await assert.rejects(unwrap({...w, [field]: raw.toString('base64')}, pair.privateKey), code('UNOPENED'), `${field} ${at}`)
    }
    await assert.rejects(unwrap({...w, [field]: other[field]}, pair.privateKey), code('UNOPENED'))
  }
})

test('each authenticated label is required', async () => {
  const pair = await keys()
  const pub = await rawPublic(pair)
  const body = zlib.deflateSync(JSON.stringify(await sample()))
  for (const labels of [{...LABEL, wrap: LABEL.pack}, {...LABEL, pack: LABEL.wrap}, {...LABEL, pack: Buffer.alloc(0)}]) {
    await assert.rejects(unwrap(nodeWrap(body, pub, labels), pair.privateKey), code('UNOPENED'))
  }
  await unwrap(nodeWrap(body, pub), pair.privateKey)
})

test('malformed wrappers are refused', async () => {
  const pair = await keys()
  const w = await wrap(await sample(), pair.publicKey)
  const bad = [null, 'x', [], {}, {...w, schema: 'bin:zkpack/v1'}, {...w, extra: 1}, {...w, eph: undefined},
    {...w, eph: w.eph + '\n'}, {...w, eph: w.eph.replace('=', '')}, {...w, eph: w.eph.slice(4)}, {...w, eph: '*'.repeat(44)},
    {...w, wrapped_key: w.wrapped_key.slice(0, -4)}, {...w, wrapped_key: w.wrapped_key + 'AAAA'},
    {...w, sealed: ''}, {...w, sealed: 'AAAA'}, {...w, sealed: w.sealed + ' '}, {...w, sealed: 7}]
  for (const [i, value] of bad.entries()) await assert.rejects(unwrap(value, pair.privateKey), code('MALFORMED'), `case ${i}`)
  await assert.rejects(unwrap({...w, sealed: 'A'.repeat(2 << 20)}, pair.privateKey), code('LIMIT'))
  // Low-order public keys: 0 and 1.
  for (const first of [0, 1]) {
    const point = Buffer.from([first, ...Buffer.alloc(31)]).toString('base64')
    await assert.rejects(unwrap({...w, eph: point}, pair.privateKey), code('MALFORMED'))
    await assert.rejects(wrap(await sample(), point), code('MALFORMED'))
  }
})

test('bad keys are refused', async () => {
  const pair = await keys()
  const p = await sample()
  const w = await wrap(p, pair.publicKey)
  const p256 = await subtle.generateKey({name: 'ECDH', namedCurve: 'P-256'}, false, ['deriveBits'])
  for (const key of [undefined, null, '', 'AAAA', {}, pair.privateKey, p256.publicKey]) {
    await assert.rejects(wrap(p, key), code('MALFORMED'))
  }
  for (const key of [undefined, 'AAAA', pair.publicKey, p256.privateKey]) {
    await assert.rejects(unwrap(w, key), code('MALFORMED'))
  }
})

test('authenticated but malformed content is refused', async () => {
  const pair = await keys()
  const pub = await rawPublic(pair)
  const p = await sample()
  const bodies = {
    plain: Buffer.from(JSON.stringify(p)),
    gzip: zlib.gzipSync(JSON.stringify(p)),
    truncated: zlib.deflateSync(JSON.stringify(p)).subarray(0, -5),
    'not JSON': zlib.deflateSync('{'),
    'not UTF-8': zlib.deflateSync(Buffer.from([0x22, 0xff, 0x22])),
    '__proto__ key': zlib.deflateSync(JSON.stringify(p).replace('{', '{"__proto__":{},')),
    empty: Buffer.alloc(0)
  }
  for (const [name, body] of Object.entries(bodies)) {
    await assert.rejects(unwrap(nodeWrap(body, pub), pair.privateKey), code('MALFORMED'), name)
  }
  const row = p.gathered[0]
  for (const value of [null, [], {...p, schema: 'v2'}, {...p, holder: 1}, {...p, asked: -1}, {...p, asked: '0'},
    {...p, title: 'x'}, {...p, gathered: {}}, {...p, gathered: [{...row, text: 'x'}]}, {...p, gathered: [{...row, t: {}}]},
    {...p, gathered: [{...row, t: 2 ** 53}]}, {...p, receipts: ['\ud800']}]) {
    await assert.rejects(unwrap(nodeWrapJson(value, pub), pair.privateKey), code('MALFORMED'))
  }
})

test('decompression stops at the limit', async () => {
  const pair = await keys()
  const bomb = zlib.deflateSync(Buffer.alloc(256 << 20, 0x20), {level: 9})
  assert.ok(bomb.length < LIMITS.json) // passes the ciphertext limit
  const w = nodeWrap(bomb, await rawPublic(pair))
  const before = process.memoryUsage()
  await assert.rejects(unwrap(w, pair.privateKey), code('LIMIT'))
  const after = process.memoryUsage()
  assert.ok(after.external - before.external < 64 << 20)

  const p = pack('me', Array.from({length: LIMITS.receipts}, () => nc.randomBytes(128).toString('hex')))
  p.gathered = Array.from({length: LIMITS.gathered}, () => ({addr: 'a', place: 'p', ref: nc.randomBytes(128).toString('hex'), t: null}))
  await assert.rejects(wrap(p, pair.publicKey), code('LIMIT'))
})

test('missing platform APIs fail closed, and local functions still work', async () => {
  const pair = await keys()
  const p = await sample()
  const w = await wrap(p, pair.publicKey)
  async function without(name, value, run) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
    try { await run() } finally { Object.defineProperty(globalThis, name, original) }
  }
  const both = async () => {
    await assert.rejects(wrap(p, pair.publicKey), code('UNAVAILABLE'))
    await assert.rejects(unwrap(w, pair.privateKey), code('UNAVAILABLE'))
    assert.equal(home(await sample(), p.receipts).readable, true)
  }
  await without('crypto', undefined, both)
  await without('crypto', {}, both) // an insecure browser context
  await without('CompressionStream', undefined, both)
  await without('DecompressionStream', undefined, both)
  const unsupported = async () => { throw new DOMException('no X25519', 'NotSupportedError') }
  await without('crypto', {subtle: {generateKey: unsupported, importKey: unsupported}}, both)
})

test('references from an opened pack can be verified again into a fresh pack', async () => {
  const pair = await keys()
  const claimed = await unwrap(await wrap(await sample(), pair.publicKey), pair.privateKey)
  const trusted = new Set([digest(1)])
  const r = await gather(pack('me', claimed.receipts), 'place-1', claimed.gathered, e => trusted.has(e.ref))
  assert.deepEqual(r.pack.gathered.map(x => x.ref), [digest(1)])
})

test('the documented export example runs as written', async () => {
  const doc = await readFile(new URL('../../docs/transport.md', import.meta.url), 'utf8')
  const source = doc.match(/```js export\n([\s\S]*?)```/)[1].replace(/^import .*\n/gm, '').replaceAll('export ', '')
  const {packVerifiedPlace} = new Function('pack', 'gather', source + '\nreturn {packVerifiedPlace}')(pack, gather)
  const bytes = new TextEncoder().encode('{"id":1}')
  const receipt = '0x' + nc.createHash('sha256').update(bytes).digest('hex')
  const place = {label: 'place-1', addr: '0x' + 'ab'.repeat(20), bytes, receipt}
  assert.deepEqual((await packVerifiedPlace(place)).gathered, [{addr: place.addr, place: 'place-1', ref: receipt, t: null}])
  await assert.rejects(packVerifiedPlace({...place, receipt: digest('other')}), /does not match/)
})

test('the module has no import and no network, storage or messaging call', async () => {
  const source = await readFile(new URL('../../site/lib/pack.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\bimport\b|\bfetch\b|XMLHttpRequest|WebSocket|EventSource|WebTransport|RTC|sendBeacon|postMessage|localStorage|indexedDB/)
})
