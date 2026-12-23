# Verify and package a Sepolia deployment

Use Node 22 and the [reviewed build](../docs/deploy.md). This command only reads chain data.
It needs a mined deployment, its expected address, and the approved founder. No key is used.

```sh
node ops/verify-deployment.mjs \
  --rpc-url "$SEPOLIA_RPC_URL" \
  --tx "$DEPLOY_TX" \
  --contract "$PLACE" \
  --founder "$FOUNDER" \
  --artifact out/Place.sol/Place.json \
  --tree tools/tree/sepolia-groups.json \
  --site site \
  --out release/sepolia
```

Omit both `--site` and `--out` for verification alone. The output must be a new directory outside the
source site. Exit 0 means verified, 1 means verification, RPC or writing failed, and 2 means bad input.
Use `--deployer ADDRESS` to require a particular transaction sender. The required `--founder` must be
nonzero and distinct from the collection. Neither tree supplies a founder.

Use a public HTTPS provider supporting EIP-1898 block hashes with canonical state for the deployment
block and its parent. Allow for over 6,000 calls, with up to eight inventory reads in flight.
Use an archive provider if needed. The default depth is 12 blocks including the deployment block,
adjustable with `--confirmations N`. Compare results from independent providers since RPC replies
are trusted. The evidence excludes the endpoint.

## Constructor and proof inputs

The Foundry artifact must target `src/Place.sol:Place` with a nonpayable
`Place(bytes32,bytes32,address)` constructor. The only accepted arguments are exactly 96 bytes,
in order of individuals root, organisations root and left-padded founder. Use the exporter's
`constructor.encodedArgs` including the leading `0x`.

The groups file contains `individuals` and `organisations`, each with `root` and an address-to-array
map named `proofs`. Both must match the Sepolia singleton in [the launch inputs](../docs/deploy.md).
The verifier recomputes each proof from the Keccak-256 of the packed address using sorted pairs.
Hex is normalized to lowercase. Any supplied chain ID must equal 11155111.

For direct creation the transaction input must equal the creation bytecode followed by the three
words. The sender and nonce must derive the receipt address.

For a factory call add `--factory ADDRESS --creation FILE`. If a different contract executed the
creation opcode, also give `--creator ADDRESS`. The file is a single JSON object.

| Method | Required fields and evidence |
|---|---|
| `create2` | `method`, `creator`, `salt` (32 bytes as received by CREATE2), `constructorArgs` (encoded hex). The derived address must match. |
| `create` | `method`, `creator`, `nonce` (integer). The creator must spend this nonce in the deployment block. The provider must support `debug_traceTransaction` with `callTracer` to check the exact init code in the successful CREATE frame. |

The creator and factory must both have code. A missing CREATE trace prevents packaging because
a nonce alone cannot establish the constructor bytes.

## Verification at the deployment block

The verifier checks the chain ID and genesis hash, successful receipt, transaction position, canonical
block and confirmation depth. It rechecks the block and receipt after all state reads. The parent block
must have no code at the collection address. Runtime bytes must match the build outside declared
immutable slots. The slots must hold both roots, founder and account deployment chain ID, including
two separate copies of the identical test root.

| Check | Required result |
|---|---|
| Constructor logs | Collection emits ordered `ConsecutiveTransfer` mints from zero for 1–60 to founder and 61–3000 to collection, no `Transfer` or `Claimed` |
| Identity | `place`, `P$T`, approved founder and pinned treasury, ERC-165, ERC-721, metadata and ERC-2981 interfaces, invalid interface refused |
| Inventory | Supply 3000, balances 60 and 2940, every owner matches its range, every `claimantOf` is zero, 0 and 3001 revert |
| Individuals | `individualsRoot`, `nextIndividualId() == 61`, `claimedIndividual(member) == false`, `isIndividual(member, []) == true` |
| Organisations | `organisationsRoot`, `nextOrganisationId() == 1531`, `claimedOrganisation(member) == false`, `isOrganisation(member, []) == true` |
| Negative proofs | Both membership functions reject an outsider and an invalid proof |
| Royalties | IDs 1 and 3000 return the treasury and floor of price divided by 50 at seven prices through uint256 max |

For IDs 1, 60, 61, 1530, 1531 and 3000, the verifier decodes the ABI string and canonical base64 JSON
from `tokenURI`. It compares SHA-256 of the decoded bytes directly with `receiptOf`. It also checks
all ordered fields `id, chainId, collection, name, tile_id, holder_address, words, place_value, bound_key`.
The holder is the founder for 1 and 60 and null for inventory. Tile, words and bound key are null and
place value is 1. Same-block claims fail verification. Later claims or transfers can change metadata
and receipts without changing this historical evidence.

## Release files

The verifier stages a copy of the source site and replaces the three handoff files in that copy.
It publishes nothing. A single rename installs the output after all checks and writes succeed.

| Relative path | Contents |
|---|---|
| `site/deployment.json` | Exactly `chainId, contract, transactionHash, blockNumber, individualsRoot, organisationsRoot, founder, codeHash`. Block number is numeric and codeHash is runtime Keccak-256. |
| `site/proofs.json` | Both groups in the generator's format |
| `site/receipt.json` and `evidence/receipt.json` | Complete mined RPC transaction receipt, identical in both files |
| `evidence/evidence.json` | `pst-deployment-evidence@1` with deployment, block, creation details, immutable offsets, checks, six content receipts, explorer links and SHA-256 per packaged site file |

## Offline tests

```sh
forge build --offline
PST_REQUIRE_COMPILED=1 node --test test/ops/*.test.mjs test/deploy/*.test.mjs
```

The Node fixtures exercise invalid inputs, RPC failures, reorgs and packaging. The compiled tests
build `test/ops/Probe.sol` with the pinned compiler and execute Place in Forge's offline EVM.
They replay actual CREATE and CREATE2 traces, constructor logs, runtime and static calls inside
synthetic transaction and block records. No provider or live deployment is tested.
