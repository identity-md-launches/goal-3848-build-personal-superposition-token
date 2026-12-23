# Deployment verifier and site packager

`ops/verify-deployment.mjs` reads one mined Sepolia (11155111) deployment, checks it against the build and the allowlist
tree, and only when every check passes writes the RPC receipt, the evidence and a configured copy of the site. It is written for
`src/Place.sol:Place(bytes32 root_)` and refuses the artifact of anything else. It cannot
sign or send: `ops/lib/rpc.mjs` refuses every method outside a list of nine reads.

Requirements: Node 22 or later. No packages to install.

## Command

```sh
node ops/verify-deployment.mjs \
  --rpc-url "$SEPOLIA_RPC_URL" \
  --tx "$DEPLOY_TX" \
  --contract "$PLACE" \
  --artifact out/Place.sol/Place.json \
  --tree tools/tree/sepolia.json \
  --site site \
  --out release/sepolia
```

Leave out `--site` and `--out` to verify without writing anything.

| Option | Meaning |
|---|---|
| `--rpc-url` | Public HTTPS endpoint. Local and IP-address hosts are refused. Its URL is never written to the evidence. |
| `--tx`, `--contract` | The deployment transaction hash and the expected Place address |
| `--artifact` | Foundry artifact from the exact deployed commit, with its metadata (`compilationTarget` must be `src/Place.sol:Place`) |
| `--tree` | Tree generator output, see below |
| `--factory`, `--creation` | Required together when the transaction called a factory |
| `--creator` | The contract that ran CREATE or CREATE2, when it is not the factory the transaction called |
| `--deployer` | Optional: the expected transaction sender |
| `--confirmations` | Minimum depth, 12 by default |
| `--site`, `--out` | Built site directory and a new output directory outside it |

Exit codes: `0` verified; `1` a check, an RPC read or the write failed; `2` bad input, before any network read. Each
failed check is printed as `FAIL <name>: expected …, got …`.

Use an endpoint that still holds state for the deployment block and its parent. Many public nodes drop state after about
128 blocks (some 25 minutes), so run soon after 12 confirmations or use an archive endpoint. It must accept block-hash
parameters (EIP-1898).

## Inputs

**Tree**: `{"root": "0x…", "proofs": {"0xaccount": ["0x…"]}}`. Every proof is recomputed with
`leaf = keccak256(abi.encodePacked(address))` and sorted pairs. For Sepolia the tree must be exactly the test allowlist
of the brief. `chainId`, if present, must be 11155111; other extra fields are ignored and not copied.

**Creation file**, for factory deployments only, supplied by whoever deployed:

```json
{ "method": "create2", "creator": "0x…", "salt": "0x… (32 bytes)", "constructorArgs": "0x2d28…8bb8" }
```

```json
{ "method": "create", "creator": "0x…", "nonce": 12 }
```

`salt` is the value CREATE2 itself received. If the factory hashes or mixes a salt first, give the result.
`constructorArgs` is everything after the build's creation code. It must be exactly the 32-byte root.

## What is checked

- **Chain**: chain id and Sepolia's genesis hash, so a local chain with a copied id fails.
- **Transaction**: status `0x1`; transaction, receipt and block agree on hash, number and position; the block is
  canonical and deep enough, and is still canonical after all other reads.
- **Direct creation**: receipt address, address derived from sender and nonce, transaction input = build creation code +
  the 32-byte root, and nothing after it. Solidity ignores trailing bytes, so such a contract would work; it is refused.
- **Factory creation**: the transaction calls `--factory`; the creator is the expected issuer and has code; the address
  follows from CREATE2 (creator, salt, creation code and exactly the root) or from CREATE (creator and a nonce spent in this
  block).
- **Both**: no code at the address in the parent block, and the collection's own constructor event in this receipt.
- **Code**: runtime equals the artifact outside declared immutables, each immutable has one value everywhere, and each
  value is known: the root, once. If `Place` later inherits `PlaceAccounts`, its two immutables are accepted only with
  the values 11155111 and the CREATE address of the collection at nonce 1. Any other value fails.
- **Event**: exactly one `ConsecutiveTransfer(1, 3000, 0x0, collection)` from the collection, and no `Transfer` from it.
- **State at the block, read by block hash**: `name()` `place`; `symbol()` `P$T`; `treasury()`; `nextId()` 1; `claimed` false
  for each tree account; `supportsInterface` true for ERC-165, ERC-721, its metadata extension and ERC-2981, and false for
  `0xffffffff`; `totalSupply()` 3000; `balanceOf(collection)` 3000; owner of 1, 2, 1500,
  2999 and 3000 is the collection; 0 and 3001 revert; `merkleRoot()`; `isAllowed` accepts each tree proof and refuses a
  bogus proof and an outsider; `royaltyInfo` returns the treasury and exactly 2%, rounded down, at seven prices up to
  2^256-1, for ids 1 and 3000.
- **Metadata at the same block, for ids 1, 2, 1500, 2999 and 3000**: `tokenURI` is a canonical ABI string holding canonical
  base64 JSON; SHA-256 of exactly the decoded bytes equals `receiptOf`; the keys are `id, chainId, collection, name, tile,
  address, words, $PLACE, bound_key` in that order; `id`, `chainId`, `collection`, `name`, `$PLACE` 1 and `bound_key` null have
  the expected values. `tile`, `address` and `words` must be present; their values are not judged.

## Output

The directory appears in one rename at the end; a failure leaves nothing.

```
release/sepolia/
  site/                     copy of --site
    proofs.json             {root, proofs}, lowercase
    deployment.json
    receipt.json            the mined deployment receipt, same bytes as evidence/receipt.json
  evidence/
    receipt.json            the eth_getTransactionReceipt result, every field as received
    evidence.json
```

`deployment.json` has exactly these fields; hex is lowercase and `codeHash` is keccak256 of the runtime code:

```
{ chainId: 11155111, contract, transactionHash, blockNumber (number), root, codeHash }
```

`evidence.json` (`schema: "pst-deployment-evidence@1"`) repeats them and adds `blockHash`, `blockTimestamp`, `codeSize`,
`immutables` (name, offsets, value), `contentReceipts` (id, sha256, byteLength), `creation`, `checks` (name, ok, expected, actual), `explorer` links and `siteSha256`
per packaged file. It holds no run time or endpoint, so two runs with the same options can be compared with `diff`.

Files of those three names already in `--site` are replaced in the copy; the source is never changed. The packager also
refuses evidence that holds a failed check, or no checks, and a receipt of another transaction.

### Two different hashes

| Value | Algorithm | Over |
|---|---|---|
| `codeHash`, `creation.initCodeHash` | Keccak-256 | runtime code; creation code + root |
| `contentReceipts[].sha256`, on chain `receiptOf(id)` | SHA-256 | decoded metadata bytes of one place |
| `siteSha256` | SHA-256 | each packaged file |

`receipt.json` is a transaction receipt, not a content receipt. A content receipt changes once, when its place is claimed
and `bound_key` is filled in, so `contentReceipts` describe the deployment block only.

## Limits

- The evidence is only as honest as the RPC endpoint. Run twice, with unrelated providers, and compare.
- With `method: "create"` the factory's creation code is not visible, so `creation.initCodeVerified` is `false`. The
  runtime, the root immutable, event and state are still checked, but bytes after the root would go unseen. Prefer `create2` evidence.
- State is read at the end of the deployment block. A claim mined in that same block fails the next id, claimed,
  inventory, owner and metadata checks. Later claims do not matter.
- Metadata is read for five ids. The other ids rest on the runtime code matching the build.
- Explorer links are built from the verified values; the tool does not open them or verify source on the explorer.

## Tests

```sh
node --test 'test/ops/*.test.mjs'
```

They run offline, in two parts. No fixture is or resembles release evidence.

- `verify-deployment.test.mjs` and `primitives.test.mjs` need only Node. They use the made-up chain and code of `fixture.mjs`.
- `compiled-place.test.mjs` builds `src/Place.sol` with `forge build --offline` into a temporary directory and deploys it on
  a private in-memory `anvil`: directly, through a CREATE2 factory and through a CREATE factory. It needs both tools and
  the pinned solc already installed. Without the tools it is skipped with a reason; set `PST_REQUIRE_COMPILED=1` to fail
  instead. Only the genesis hash is substituted there, inside the test's RPC function.
