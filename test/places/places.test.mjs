import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { catalogue, resolvePlace, verifyWalk } from '../../site/lib/places.js'

const hash = input => createHash('sha256').update(input).digest('hex')
const zero = '0'.repeat(64)
function stamp(n, x, t, parent = zero) {
  return { n, x, t, parent, hash: hash(['chainstamp-001', n, x, t, parent].join('|')) }
}
function walk() {
  const start = stamp('0', '1', '0')
  const next = stamp('1', '4', '1', start.hash)
  return [start, next, stamp('2', '31', '8', next.hash)]
}

test('complete canonical prefix, including values beyond Number precision', async () => {
  const rows = walk()
  let x = 31n, t = 8n
  while (rows.length < 50) {
    ;[x, t] = [4n*x + 15n*t, x + 4n*t]
    rows.push(stamp(String(rows.length), String(x), String(t), rows.at(-1).hash))
  }
  assert.equal(await verifyWalk(rows), true)
})

test('altered stamps fail even with recomputed hashes', async () => {
  const [a, b, c] = walk()
  for (const bad of [[], new Array(3002), [b], [a,c], [a,b,{ ...c, hash: zero }],
    [stamp('0','1','0','a'.repeat(64))], [a,stamp('1','4','1')],
    [a,stamp('1','31','8',a.hash)], [a,stamp('1','4','2',a.hash)],
    [a,stamp('01','4','1',a.hash)], [stamp('0','01','0')], [stamp('0','1',0)],
    [stamp('0','1','9'.repeat(100000))]]) {
    assert.equal(await verifyWalk(bad), false)
  }
})

function fixture(edit = () => {}) {
  const query = { chainId: 11155111, collection: '0x' + 'ab'.repeat(20), id: 42 }
  const tile = 'aperiodic-04'
  const files = new Map([[tile, Buffer.from('<svg onload="throw 1"/>')],
    ['eintile-24', Buffer.from('second inert fixture')]])
  const manifest = {
    version: 1, chainId: query.chainId, collection: query.collection,
    firstId: 41, lastId: 42, walk: walk(),
    assets: Array.from(files, ([tile, bytes]) => ({ tile, sha256: hash(bytes) })),
    places: [
      { id: 42, tile, address: 'ein:west', words: ['sample'], route: '/a/b', walkIndex: 1,
        geometry: [1,2], placement: { x: '2' }, layingOrder: 7, relations: [41],
        payloads: ['opaque'], proofs: [{ proof: 'fixture' }] },
      { id: 41, tile: 'eintile-24', address: 'ein:east', words: ['test'], route: '/b' }
    ]
  }
  edit(manifest)
  const manifestBytes = Buffer.from(JSON.stringify(manifest))
  return { manifest, args: [query, { manifestBytes, files }, hash(manifestBytes)] }
}

test('catalogue and explicit assignment preserve source order and data', async () => {
  assert.equal(Object.keys(catalogue).length, 28)
  assert.equal(catalogue['aperiodic-01'], 'Penrose kite')
  assert.equal(catalogue['eintile-02'], 'eintile-02')
  const { manifest, args } = fixture()
  const pending = resolvePlace(...args)
  args[1].manifestBytes.fill(0)
  assert.deepEqual(await pending, { available: true, manifest, place: manifest.places[0], stamp: manifest.walk[1] })
  const other = fixture().args
  other[0].id = 41
  assert.equal((await resolvePlace(...other)).stamp, null)
})

test('disabled, untrusted or modified data never yields a place', async () => {
  assert.deepEqual(await resolvePlace(), { available: false, reason: 'disabled' })
  const [q, bundle, pin] = fixture().args
  assert.equal((await resolvePlace(q, bundle)).reason, 'pin')
  assert.equal((await resolvePlace(q, bundle, zero)).reason, 'pin')
  const padded = Buffer.concat([bundle.manifestBytes, Buffer.from(' ')])
  assert.equal((await resolvePlace(q, { ...bundle, manifestBytes: padded }, pin)).reason, 'pin')
  bundle.files.get('eintile-24')[0] ^= 1
  assert.equal((await resolvePlace(q, bundle, pin)).reason, 'assets')
  bundle.files.delete('eintile-24')
  assert.equal((await resolvePlace(q, bundle, pin)).reason, 'assets')
})

test('identity and coverage are checked against the entire pinned manifest', async () => {
  for (const change of [{ id: 40 }, { id: 3001 }, { id: '42' }, { chainId: 1 },
    { collection: '0x' + 'bc'.repeat(20) }]) {
    const [q, ...rest] = fixture().args
    assert.equal((await resolvePlace({ ...q, ...change }, ...rest)).available, false)
  }
  for (const edit of [
    m => m.places.pop(), m => m.firstId = 0, m => m.lastId = 3001,
    m => m.places[1].id = 42, m => m.places[1].id = 40,
    m => m.places[1].address = 'ein:west', m => m.places[1].address = m.collection,
    m => m.places[1].words = [], m => m.places[1].route = '/../a',
    m => m.places[1].tile = 'eintile-01', m => m.assets.push(m.assets[0]),
    m => m.walk[2].hash = zero, m => m.places[1].walkIndex = 3
  ]) assert.equal((await resolvePlace(...fixture(edit).args)).available, false, String(edit))
})

test('full supply, inclusive walk limit and no implicit assignment', async () => {
  const { args } = fixture(m => {
    m.firstId = 1
    m.lastId = 3000
    m.places = Array.from({ length: 3000 }, (_, i) => ({
      ...m.places[1], id: i + 1, address: 'ein:fixture-' + i
    }))
    let x = 31n, t = 8n
    while (m.walk.length < 3001) {
      ;[x, t] = [4n*x + 15n*t, x + 4n*t]
      m.walk.push(stamp(String(m.walk.length), String(x), String(t), m.walk.at(-1).hash))
    }
    m.places[0].walkIndex = 3000
  })
  args[0].id = 1
  const result = await resolvePlace(...args)
  assert.equal(result.available, true)
  assert.equal(result.stamp.n, '3000')
  assert.equal(result.manifest.places.at(-1).id, 3000)
})

test('no walk needed for a pinned mapping without walk references', async () => {
  const { args } = fixture(m => {
    delete m.walk
    delete m.places[0].walkIndex
  })
  const result = await resolvePlace(...args)
  assert.equal(result.available, true)
  assert.equal(result.stamp, null)
})
