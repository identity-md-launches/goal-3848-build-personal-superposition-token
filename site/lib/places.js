// Optional offline drop convention. See docs/places.md for the trust boundary.
const names = ['Penrose kite', 'Penrose dart', 'Pinwheel', 'ein-monotile hat', 'loop-tile']
const words = Array.from({ length: 23 }, (_, i) => 'eintile-' + String(i + 2).padStart(2, '0'))
export const catalogue = Object.freeze(Object.fromEntries([
  ...names.map((name, i) => ['aperiodic-0' + (i + 1), name]),
  ...words.map(word => [word, word])
]))

const digest = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/.test(value)
const id = value => Number.isInteger(value) && value >= 1 && value <= 3000
const collectionAddress = value => typeof value === 'string' &&
  /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) !== 0n
const label = value => typeof value === 'string' && value.length <= 128 &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value)

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

// Require the whole prefix from n=0. Never iterate to a supplied index.
export async function verifyWalk(stamps) {
  try {
    if (!Array.isArray(stamps)) return false
    const count = stamps.length
    if (!Number.isInteger(count) || count < 1 || count > 3001) return false
    let x = 1n, t = 0n, parent = '0'.repeat(64)
    const checks = []
    for (let i = 0; i < count; i++) {
      const row = stamps[i]
      if (row?.n !== String(i) || row.x !== String(x) || row.t !== String(t) ||
          x*x - 15n*t*t !== 1n || row.parent !== parent || !digest(row.hash)) return false
      checks.push([`chainstamp-001|${i}|${x}|${t}|${parent}`, row.hash])
      parent = row.hash
      const next = 4n*x + 15n*t
      t = x + 4n*t
      x = next
    }
    const encoder = new TextEncoder()
    for (const [message, hash] of checks) {
      if (await sha256(encoder.encode(message)) !== hash) return false
    }
    return true
  } catch {
    return false
  }
}

function requireValid(condition, reason) {
  if (!condition) throw new Error(reason)
}

function validatePlaces(manifest) {
  const { firstId, lastId, places, assets, walk } = manifest
  requireValid(id(firstId) && id(lastId) && firstId <= lastId &&
    Array.isArray(places) && places.length === lastId - firstId + 1, 'coverage')
  requireValid(Array.isArray(assets) && assets.length <= 28, 'assets')
  const tiles = new Set()
  for (const asset of assets) {
    requireValid(typeof asset?.tile === 'string' && Object.hasOwn(catalogue, asset.tile) &&
      !tiles.has(asset.tile) && digest(asset.sha256), 'assets')
    tiles.add(asset.tile)
  }

  const ids = new Set(), addresses = new Set(), indices = new Set()
  for (const place of places) {
    requireValid(id(place?.id) && place.id >= firstId && place.id <= lastId &&
      !ids.has(place.id), 'coverage')
    ids.add(place.id)
    requireValid(tiles.has(place.tile) && Array.isArray(place.words) &&
      place.words.length > 0 && place.words.length <= 32 && place.words.every(label) &&
      typeof place.route === 'string' && place.route.length <= 512 &&
      place.route.startsWith('/') && place.route.slice(1).split('/').every(label) &&
      typeof place.address === 'string' && place.address.startsWith('ein:') &&
      label(place.address.slice(4)) && !addresses.has(place.address), 'place')
    addresses.add(place.address)
    if (place.walkIndex !== undefined) {
      const index = place.walkIndex
      requireValid(Array.isArray(walk) && Number.isInteger(index) && index >= 0 &&
        index < walk.length && !indices.has(index), 'walk')
      indices.add(index)
    }
  }
}

// The pin belongs to the caller's trusted release data, outside the bundle.
export async function resolvePlace(query, bundle, trustedSha256) {
  const unavailable = reason => ({ available: false, reason })
  if (!bundle) return unavailable('disabled')
  if (!digest(trustedSha256)) return unavailable('pin')
  try {
    const { chainId, collection, id: tokenId } = query
    const { manifestBytes, files } = bundle
    requireValid(manifestBytes instanceof Uint8Array && manifestBytes.byteLength <= 16 * 1024 ** 2, 'manifest')
    const bytes = new Uint8Array(manifestBytes)
    requireValid(await sha256(bytes) === trustedSha256, 'pin')
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const manifest = JSON.parse(source)
    // Reject ambiguous duplicate keys and lossy numeric conversions.
    requireValid(manifest?.version === 1 && JSON.stringify(manifest) === source, 'manifest')
    requireValid(chainId === 11155111 && manifest.chainId === chainId && id(tokenId) &&
      collectionAddress(collection) && collectionAddress(manifest.collection) &&
      manifest.collection.toLowerCase() === collection.toLowerCase(), 'identity')
    validatePlaces(manifest)
    const place = manifest.places.find(row => row.id === tokenId)
    requireValid(place, 'unmapped')
    requireValid(files instanceof Map && files.size === manifest.assets.length, 'assets')
    let total = 0
    for (const asset of manifest.assets) {
      const file = files.get(asset.tile)
      requireValid(file instanceof Uint8Array && file.byteLength > 0, 'assets')
      total += file.byteLength
      requireValid(total <= 32 * 1024 ** 2 && await sha256(new Uint8Array(file)) === asset.sha256, 'assets')
    }
    if (manifest.walk !== undefined) requireValid(await verifyWalk(manifest.walk), 'walk')
    const stamp = place.walkIndex === undefined ? null : manifest.walk[place.walkIndex]
    return { available: true, place, stamp, manifest }
  } catch (error) {
    const reasons = ['manifest', 'pin', 'identity', 'coverage', 'place', 'assets', 'walk', 'unmapped']
    return unavailable(reasons.includes(error?.message) ? error.message : 'invalid')
  }
}
