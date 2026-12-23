# Optional P$T service status

Import the browser ES module from the site root. The viewer can render immediately without external data.

```js
import { serviceStatus } from './lib/services.js'

const view = await serviceStatus()
tickerElement.textContent = view.ticker
// P$T* · $PLACE 1 · $CURRENT unavailable
```

`serviceStatus(evidence?, trust?)` returns a promise for a display snapshot. Both arguments default to empty objects. Use plain JSON for evidence. Pass trusted settings and local verifier functions separately in application code. Never derive trust from the records being checked. There are no built-in sources, approved endpoints, terms, membership contracts or verifiers. No requests, wallet calls, timers, fees or state changes occur. Requires structuredClone and, for terms, Web Crypto SHA-256 in a secure context.

## Reading the result

- `ticker` always shows the native mark and fixed place unit. Only a verified quote replaces “unavailable” with a decimal value and currency.
- `alpha` reads “49% alpha (design intent only)”. It grants no weight, quorum share or voting power.
- `quote`, `terms`, `snapshot` and each seat's `consent`, `provisioning`, `governance` use the following states.

| state | meaning |
| --- | --- |
| unavailable | absent or null input |
| unverified | supplied but malformed, stale, untrusted or failed a check. Only a diagnostic reason accompanies the state |
| verified | checked fields present. Read the actual boolean for a positive or negative assertion |

Render strings with textContent. Discard old results on context changes and guard against out-of-order promises. Replace expired quotes with unavailable and recompute using a fresh trusted time before display. The module has no clock or refresh loop.

## Trust boundary

`trust.contract` must identify the independently pinned Sepolia collection. Chain ID is always numeric 11155111. Addresses are nonzero 0x-prefixed 20-byte hex, compared case-insensitively. Hashes use 0x-prefixed 32-byte hex. Use identical lowercase block hashes throughout.

Each named verifier takes one isolated copy of the complete corresponding record, including any extra proof fields. It must authenticate that record's relevant fields against independent authority using only supplied material, and return literal true synchronously or by promise. Missing functions, other results and exceptions fail closed. A source label or a public verified flag proves nothing. Never use an unconditional success callback in production. Supply bounded JSON and terminating local checks.

### Quote

`evidence.quote` fields and the corresponding policy

| fields | requirement |
| --- | --- |
| chainId, contract | Sepolia and pinned collection |
| asset, source | nonblank strings matching trust.asset and trust.source exactly. Pin the native issue identifier and approved source |
| currency, decimals | match trust.currency and trust.decimals. Uppercase alphanumeric currency code starting with a letter, 1–16 characters. Integer scale 0–255 |
| amount | unsigned base-10 unit string, 1–78 digits without redundant leading zeros |
| timestamp | positive safe integer Unix seconds. Age from zero through trust.maxAge inclusive using trust.now. Both settings are positive safe integers in seconds |

`trust.verifyQuote` must authenticate the complete quote including time, denomination and issue. Verified output includes chainId, contract, asset, source, currency, decimals, timestamp and exact fixed-point string `value`. No floating point conversion, inference from $PLACE or fallback price.

### Terms

`evidence.terms` contains `title` exactly “EINMESH SERVICE TERMS v1”, nonblank `text` and `sha256`. Hash the exact UTF-8 text including any final newline, without normalization. The recomputed hash must match both the supplied digest and `trust.termsSha256`. Only when the pin is absent or null can `trust.verifyTerms` authenticate the document instead. Verified output contains title, text and lowercase sha256. This establishes document identity alone.

### Seats

`evidence.snapshot` contains chainId, contract, blockNumber, blockHash and a seats array. Pin the positive safe integer block number and nonzero hash with `trust.blockNumber` and `trust.blockHash`. Each seat supplies a unique integer tokenId from 1 through 3000, owner address and boolean claimed. Invalid rows or duplicates invalidate the entire snapshot. Subsets are allowed.

`trust.verifySnapshot` must authenticate all rows against the same canonical block, including current ownerOf and per-token claim history (nonzero claimantOf in the merged Place contract). A wallet's claimed flag cannot establish per-token eligibility. Use the enclosing snapshot for every row's chain, contract and block. Reject conflicting proof context. Refresh on transfer or reorg.

Verified output repeats the block fields and returns seats in input order with tokenId, owner, claimed and eligibleVoices (1 if claimed, otherwise 0). Eligibility follows the current owner. Multiple distinct IDs can belong to one owner. No tally, ballot or D@ activation follows from eligibility.

Each optional nested seat record must independently repeat chainId, contract, blockNumber, blockHash, tokenId and owner exactly for the claimed seat, plus these fields.

| seat key | kind string | explicit boolean | trust callback |
| --- | --- | --- | --- |
| consent | accepted | accepted | verifyConsent |
| provisioning | provisioned | provisioned | verifyProvisioning |
| governance | activated | activated | verifyGovernance |

Consent also requires termsSha256 matching the verified document's lowercase digest. Verify explicit holder consent separately from service provisioning and D@ activation. Each verifier must check authority, purpose and validity at the pinned block, including revocations and ownership transitions. The verified nested result contains just state and the indicated boolean. A verified provisioning record reports service status alone. No record triggers a signup or transfers personal consent.

## Offline checks

Run `node --test test/services/*.test.mjs` with Node 22.23 or compatible. Fixtures simulate external verifiers. Browser integration, real proof validation and upstream data availability remain outside this module.
