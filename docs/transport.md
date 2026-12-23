# Pack transport

`site/lib/pack.js` is an optional ES module for carrying references to verified place receipts. It runs in browsers and
Node with no dependencies. The site and contracts do not need it, and nothing loads it yet.

It opens no connection, stores nothing and reads only what the caller passes in. A pack conveys no identity, title or
permission. Its holder field is a label anyone can type, and despite the "zk" in the format's name a pack proves
nothing. Ownership comes only from the Place contract.

## Export a verified place

This keeps a digest only if the place's bytes hash to it, then saves the pack as a local file. Take `receipt` from
`receiptOf(id)` and `bytes` from the decoded `tokenURI(id)`. The site's `snapshot()` in `place.js` returns both after
comparing them, as `digest` and `bytes`.

```js export
import {pack, gather} from './lib/pack.js'

export async function packVerifiedPlace({label, addr, bytes, receipt}) {
  const {pack: result, kept} = await gather(pack('my places', [receipt]), label, [{ref: receipt, addr, bytes}], async entry => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', entry.bytes))
    return '0x' + Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') === entry.ref
  })
  if (kept !== 1) throw new Error('Place content does not match its receipt')
  return result
}
```

```js
const result = await packVerifiedPlace({label: 'place-1', addr: contractAddress, bytes, receipt})
const link = document.createElement('a')
link.href = URL.createObjectURL(new Blob([JSON.stringify(result)], {type: 'application/json'}))
link.download = 'pack.json'
link.click()
setTimeout(() => URL.revokeObjectURL(link.href), 1000)
```

Nothing is sent. The file is readable by anyone who gets it, so avoid a holder label you would not publish. To encrypt
it for one recipient, save `await wrap(result, recipientPublicKey)` instead.

## Functions

| Function | Result |
|---|---|
| `pack(holder, receipts)` | A new pack |
| `slit(entries, verify, {size, offset, place})` | `{good, refused, read}` for one window of entries |
| `gather(pack, place, entries, verify, {size, offset})` | `{pack, read, kept, duplicates, refused}` for one visit |
| `tour(pack, places, verify, {slit, slitsPerPlace, budget})` | `{pack, read, budget, places}` over several places |
| `home(pack, receipts)` | `{readable, entries, asked}` |
| `wrap(pack, recipient)` | A wrapped pack. `recipient` is an X25519 public `CryptoKey` or its raw 32 bytes in base64 |
| `unwrap(wrapped, privateKey)` | The pack. `privateKey` is an X25519 private `CryptoKey` that allows `deriveBits` |

All but `pack` and `home` are async. `gather` and `tour` return a new pack and leave the one passed in unchanged.

**Entries.** `{ref, addr, t}` plus any evidence the verifier needs. `t` is optional. Only `ref`, `addr`, `t` and the
place label are kept. Entries must be cloneable data, and are copied before the verifier runs.

**Verifier.** `verify(entry, place)` must return, or resolve to, exactly `true`. Any other value or an exception refuses
the entry, and `refused` gives the reason: `malformed`, `not accepted` or `verifier failed`. The module cannot tell a
good verifier from `() => true`. It sets no timeout, so a verifier that never settles leaves the call pending.

**Order.** The last entry in an array is the newest. A slit reads the newest entries, and `offset` skips that many. A
tour gives every place one slit before any gets a second, moving to older entries. `unread` counts what it left.

**Home.** Compares receipts as a multiset: order is ignored, repeats count. This decides what to display. It does not
protect an unwrapped pack.

**Errors.** Thrown errors have `name` `PackError` and a `code`: `MALFORMED`, `LIMIT`, `UNOPENED` (wrong recipient or
altered data) or `UNAVAILABLE` (a platform API is missing). There is no plaintext fallback.

### Limits

`LIMITS` holds the ceilings. Options can lower the first three and never raise them. The tour limits apply to each
call, not to repeated calls.

| Limit | Value |
|---|---|
| Entries per visit | 8 |
| Visits per place in a tour | 4 |
| Entries read per tour, refused ones included | 64 |
| Places per tour | 64 |
| Receipts, and gathered references, per pack | 3,000 each |
| Characters (UTF-16 units) per string | 256 |
| Pack JSON, before compression and while decompressing | 1 MiB |

## Format

A pack, `bin:zkpack/v1`:

```json
{"asked":0,"gathered":[{"addr":"…","place":"…","ref":"…","t":null}],"holder":"…","receipts":["…"],"schema":"bin:zkpack/v1"}
```

`asked` starts at 0. The module preserves it and never increments it.

A wrapped pack has `schema` `bin:zkpack-wrapped/v1` and three fields in padded standard base64:

| Field | Bytes |
|---|---|
| `eph` | Fresh ephemeral X25519 public key (32) |
| `wrapped_key` | Nonce (12), then the encrypted content key (32) and tag (16) |
| `sealed` | Nonce (12), then the encrypted body and tag (16) |

1. X25519 between the ephemeral key and the recipient's key gives the shared secret. An all-zero result is refused.
2. HKDF-SHA-256 with no salt and info `bin:zkpack-wrap/v1` derives a 32-byte wrapping key.
3. AES-256-GCM encrypts a random content key under it, with `bin:zkpack-wrap/v1` as associated data.
4. AES-256-GCM encrypts the zlib-compressed, key-sorted UTF-8 JSON under the content key, with `bin:zkpack/v1` as
   associated data.

Web Crypto does all the cryptography and Compression Streams the zlib.

### Interoperability

The format was read from `transport/zkpack_public.py` in
[cypher-shield-01.zip](https://pds.ein.place/drop/cypher/cypher-shield-01.zip), SHA-256
`fd36e8ea28fffd0cc22724612f66140014e94fd3e26e1c242404125bbb834c9b`. That code was read, not run or copied. The tests
instead check both directions against two separate implementations written here: `node:crypto` with `node:zlib`, and
Python's `cryptography`, which is the library that file uses.

Differences from that file:

- It writes JSON with spaces and `\u` escapes; this module writes compact UTF-8. Both parse the same.
- It adds `visits` and `tours` to packs and a `primitive` note to wrapped packs. This module accepts and discards them.
  Any other extra field is refused.
- Its `ref` is the first 16 characters of a signature. Here `ref` is what the caller supplies, normally the full digest.
- Its tour rereads the newest slit each round and can store repeats. This one moves on and removes repeats.
- It changes packs in place and returns `entries: 0` from a refused `home`. This module returns a new pack and `[]`.
- It takes raw private keys. This module takes only a `CryptoKey`, which can be non-extractable.

## Limitations

- **The sender is unknown.** Anyone with a public key can wrap a pack to it. An opened pack is the sender's claim, so
  verify its references again: pass `opened.gathered` to `gather` with a fresh pack and your own verifier.
- **No forward secrecy for the recipient.** A leaked recipient key opens every pack wrapped to it.
- **Not post-quantum.** X25519 is classical.
- **Size is visible.** So is the ephemeral key. Compression makes the size depend on the content.
- **A reference can go stale.** A place's receipt may change after it is packed, for instance on claim.
- **Browser support.** Wrapping needs HTTPS or localhost, and a browser with X25519 in Web Crypto. The other functions
  need neither.
- **Key storage is the caller's.** The module neither creates nor stores recipient keys.

## Tests

From the repository root, offline, with Node 22 or later:

```sh
node --test test/transport/pack.test.mjs
node test/transport/browser.mjs
```

The Python check is skipped if `python3` with `cryptography` is absent. The browser check needs Playwright and Chromium;
`IMD_PLAYWRIGHT` and `PLAYWRIGHT_BROWSERS_PATH` can point to them. All keys are generated for each run.
