# Deployment verifier and site packager

`ops/verify-deployment.mjs` reads one mined Sepolia (11155111) deployment, checks it against the build and the allowlist
tree, and only when every check passes writes the RPC receipt, the evidence and a configured copy of the site. It cannot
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
| `--artifact` | Foundry artifact from the exact deployed commit |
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
{ "method": "create2", "creator": "0x…", "salt": "0x… (32 bytes)", "constructorArgs": "0x…" }
```

```json
{ "method": "create", "creator": "0x…", "nonce": 12 }
```

`salt` is the value CREATE2 itself received. If the factory hashes or mixes a salt first, give the result.
`constructorArgs` is the ABI-encoded tail after the build's creation code, `"0x"` when there is none.

## What is checked

- **Chain**: chain id and Sepolia's genesis hash, so a local chain with a copied id fails.
- **Transaction**: status `0x1`; transaction, receipt and block agree on hash, number and position; the block is
  canonical and deep enough, and is still canonical after all other reads.
- **Direct creation**: receipt address, address derived from sender and nonce, transaction input = build creation code +
  constructor arguments.
- **Factory creation**: the transaction calls `--factory`; the creator is the expected issuer and has code; the address
  follows from CREATE2 (creator, salt, creation code and arguments) or from CREATE (creator and a nonce spent in this
  block).
- **Both**: no code at the address in the parent block, and the collection's own constructor event in this receipt.
- **Code**: runtime equals the artifact outside declared immutables, and each immutable has one value everywhere.
- **Event**: exactly one `ConsecutiveTransfer(1, 3000, 0x0, collection)` from the collection, and no `Transfer` from it.
- **State at the block, read by block hash**: `totalSupply()` 3000; `balanceOf(collection)` 3000; owner of 1, 2, 1500,
  2999 and 3000 is the collection; 0 and 3001 revert; `merkleRoot()`; `isAllowed` accepts each tree proof and refuses a
  bogus proof and an outsider; `royaltyInfo` returns the treasury and exactly 2%, rounded down, at six prices for ids 1
  and 3000.

## Output

The directory appears in one rename at the end; a failure leaves nothing.

```
release/sepolia/
  site/                     copy of --site
    proofs.json             {root, proofs}, lowercase
    deployment.json
  evidence/
    receipt.json            the eth_getTransactionReceipt result, every field as received
    evidence.json
```

`deployment.json` has exactly these fields; hex is lowercase and `codeHash` is keccak256 of the runtime code:

```
{ chainId: 11155111, contract, transactionHash, blockNumber (number), root, codeHash }
```

`evidence.json` (`schema: "pst-deployment-evidence@1"`) repeats them and adds `blockHash`, `blockTimestamp`, `codeSize`,
`immutables` (offsets and values), `creation`, `checks` (name, ok, expected, actual), `explorer` links and `siteSha256`
per packaged file. It holds no run time or endpoint, so two runs with the same options can be compared with `diff`.

## Limits

- The evidence is only as honest as the RPC endpoint. Run twice, with unrelated providers, and compare.
- With `method: "create"` the factory's creation code is not visible, so `creation.initCodeVerified` is `false`. The
  runtime, event and state are still checked. Prefer `create2` evidence.
- State is read at the end of the deployment block. A claim mined in that same block fails the inventory check.
- Explorer links are built from the verified values; the tool does not open them or verify source on the explorer.

## Tests

```sh
node --test 'test/ops/*.test.mjs'
```

They run offline on synthetic chains built in `test/ops/fixture.mjs`. No fixture is or resembles release evidence.
