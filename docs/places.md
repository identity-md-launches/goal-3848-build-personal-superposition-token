# Optional P$T place data

The [launch specification](https://pds.ein.place/drop/launch-20261223/pst-spec.md)
describes the line and preservation requirements. The following format is a
**drop convention** for offline verification. No verified ID assignments,
collection configuration, pins, licensed art, walk or place service ship here.
Leave resolution disabled until those inputs are independently reviewed.
The textual catalogue alone establishes no binding.

## Browser API

Import from a secure context with ES modules, BigInt, TextEncoder, TextDecoder
and Web Crypto. No installation, wallet, network requests or DOM access.

```js
import { catalogue, resolvePlace, verifyWalk } from './lib/places.js'

async function describe(query, bundle, trustedSha256) {
  const result = await resolvePlace(query, bundle, trustedSha256)
  if (!result.available) return 'Place unavailable (' + result.reason + ')'
  const { tile, words, address } = result.place
  return [catalogue[tile], words.join(' '), address].join(' · ')
}
```

Use textContent for display. Never inject payloads or SVG, execute markup,
follow routes or interpret addresses as URLs. The resolver returns no asset
bytes. The frozen catalogue maps aperiodic-01 through aperiodic-05 to Penrose
kite, Penrose dart, Pinwheel, ein-monotile hat and loop-tile respectively.
The 23 eintile-02 through eintile-24 entries use their own codes as labels.

Supply ordinary data objects. The query contains numeric chainId 11155111,
collection (nonzero 0x-prefixed 20-byte hex contract, case insensitive)
and numeric integer id in 1..3000. Use the independently verified deployment
and requested token. No claimant, treasury or owner address participates.

The bundle holds manifestBytes (Uint8Array) and files (Map from tile code to
nonempty Uint8Array). Supply trustedSha256 separately from an authenticated
release channel. Never take it from the bundle or derive it from the received
file. All SHA-256 values use 64 lowercase hex characters without a prefix.
The resolver snapshots and hashes the exact manifest bytes before decoding,
then checks every declared asset against the pinned digests. Keep files stable
during verification. The result gives no assurance about later mutations.

Success returns { available: true, place, stamp, manifest }. The selected
record and optional stamp reference the newly parsed manifest. Treat it as
read-only. A missing walk reference yields null. Failure returns only
{ available: false, reason }. Reasons include disabled (no bundle), pin,
manifest, identity, coverage, unmapped, assets, place, walk and invalid
(including unexpected parsing or runtime errors). Never substitute a guessed
place or walk on failure.

## Manifest version 1

Use at most 16 MiB of UTF-8 JSON, no BOM or trailing newline. Require exact
JSON.stringify round-trip after JSON.parse to exclude duplicate keys and
noncanonical number spellings. Encode precision-sensitive values as strings.
The pin always covers the original bytes.

- Set version to 1 and chainId and collection to the query identity.
- Declare integer firstId and lastId inclusive within 1..3000. Use 1 and
  3000 for a full release. A smaller explicitly pinned interval covers only
  that interval. The places array must contain exactly one record per covered
  ID in any order. An invalid unrelated record also disables resolution.
- Each assets entry is { tile, sha256 } with a unique catalogue code. Provide
  exactly those files, at most 32 MiB total. Multiple records may share a
  design. Digests bind bytes only and convey no license or format assurance.
- A place requires id, tile (declared asset code), words (1..32 labels),
  route (slash-prefixed path of labels, at most 512 characters), and address
  (unique literal ein: followed by a label). Labels are 1..128 ASCII characters,
  start with a letter or digit and continue with letters, digits, dot, underscore
  or hyphen. Comparison is case sensitive. These are syntax checks only.
- Keep canonical tile identifiers, geometry, placement, layingOrder, relations,
  payloads, proofs and any additional data in the original records or manifest.
  The resolver preserves fields and array order without evaluating the geometry,
  validating opaque proofs or rewriting history.
- Optional walkIndex is a unique zero-based integer into the manifest's walk
  array. Omit it for an unlinked place. If walk is present the entire prefix
  must verify, including steps beyond the selected place.

## Independent walk checks

await verifyWalk(stamps) returns a boolean. Supply 1..3001 consecutive entries
{ n, x, t, parent, hash } starting at n = 0. Use canonical nonnegative decimal
strings for n, x and t. Begin at (1,0) and advance by (4x+15t,x+4t). The
verifier computes expected coordinates in BigInt, checks x²−15t² = 1 and
compares decimal strings without parsing or looping to attacker-supplied values.
The first parent is 64 ASCII zeroes. Each following parent equals the previous
hash. Hash the exact UTF-8 string `chainstamp-001|n|x|t|parent` with values
substituted and no newline. The step cap is a local resource limit independent
of token numbering. A valid walk alone establishes no token assignment.

Keep these stamps separate from SHA-256 receipts over decoded tokenURI
metadata bytes. Continue checking those receipts independently in the viewer.
Run `node --test test/places/places.test.mjs` offline with modern Node.
