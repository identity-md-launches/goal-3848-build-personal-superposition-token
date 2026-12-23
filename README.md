# P$T place drop

This repository builds the Sepolia (chain 11155111) rehearsal of the [Personal Superposition Token design](https://pds.ein.place/drop/launch-20261223/pst-spec.md). `Place` is an ERC-721 collection of 3,000 places created at deployment. IDs 1–60 go directly to the approved founder; the collection holds IDs 61–1530 for individuals and 1531–3000 for organisations. Each group has its own Merkle root, claim counter and one-claim-per-address flag. A valid proof admits the caller to that group's **next** place; it reserves no particular ID. Claims cost 0 ETH plus network gas. Transfers carry no collection fee. ERC-2981 reports a royalty of `salePrice / 50` (2%, rounded down) to the fixed treasury `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc`; it does not collect a transfer fee.

The constructor is `Place(bytes32 individualsRoot_, bytes32 organisationsRoot_, address founder_)`. It rejects a zero root or founder and makes no external call. It emits `ConsecutiveTransfer(1,60,zero,founder)` and `ConsecutiveTransfer(61,3000,zero,collection)`. The claim methods are `claimIndividual(bytes32[])` and `claimOrganisation(bytes32[])`; the matching getters are `individualsRoot`, `organisationsRoot`, `founder`, `nextIndividualId`, `nextOrganisationId`, `claimedIndividual(address)`, `claimedOrganisation(address)`, `isIndividual(address,bytes32[])` and `isOrganisation(address,bytes32[])`. Both paths emit `Claimed(address,uint256)` and use `InvalidProof`, `AlreadyClaimed` and `SoldOut` for their corresponding refusals. Leaves are `keccak256(abi.encodePacked(address))` with sorted sibling pairs.

`tokenURI(id)` contains base64 JSON with keys in this order: `id`, `chainId`, `collection`, `name`, `tile_id`, `holder_address`, `words`, `place_value`, `bound_key`. Tile and words are currently null, place value is 1, the holder is null while the collection holds the place, and the bound key is the original claimant or null. `receiptOf(id)` is SHA-256 of the decoded JSON bytes. A change of holder changes that receipt. A token account is created on claim; the current owner can activate one for a founder place. [Account details](docs/accounts.md) describe its separate control rules.

## Release status and fixture

| Chain | Status |
| --- | --- |
| Sepolia 11155111 | **Pending.** No verified deployment address, transaction or receipt exists in this repository. |
| Ethereum mainnet 1 | **Not released.** See the [mainnet README](docs/mainnet.md). |

For **Sepolia testing only**, both roots are `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8`. The sole member of each tree is the treasury address above, with proof `[]`. If it claims first in each pool, it receives IDs 61 and 1531. The founder is a separate constructor input to be approved by the owner; the test fixture used by `script/Sepolia.s.sol` uses the treasury as founder only for its local rehearsal.

## Repository map

| Path | Purpose |
| --- | --- |
| `src/Place.sol`, `src/collection/` | Place ERC-721, pool claims, metadata and receipts |
| `src/accounts/` | Claim-activated and founder-activated token accounts |
| `src/records/PlaceRecords.sol` | Standalone seat-record component, not inherited by Place |
| `tools/tree/` | Offline sorted-pair tree generator, vectors and `sepolia-groups.json` |
| `script/Sepolia.s.sol`, `tools/deploy/export.mjs` | Local deployment rehearsal and audited-input export; [guide](docs/deploy.md) |
| `ops/` | Read-only Sepolia deployment verifier and site packager; [interface](ops/README.md) |
| `site/` | Static Sepolia claim viewer; [handoff format](site/README.md) |
| `site/lib/` | Optional pack, place-data and service-status modules; [place-data limits](docs/places.md) |
| `test/` | Foundry, Node and optional Chromium checks |

## Offline build and checks

Run from the repository root with Foundry, cached solc 0.8.26 and Node 22 or later. These commands use the checkout's existing dependencies and settings. The counts below are from this checkout; pass/fail are test counts, not a deployment claim.

| Command | Result |
| --- | --- |
| `forge fmt --check` | exit 0 |
| `forge build --offline --sizes` | exit 0; Place runtime 17,693 bytes, init code 18,322 bytes before arguments |
| `forge test --offline --summary` | 65 passed, 0 failed, 0 skipped across 8 suites |
| `node --test tools/tree/tree.test.mjs` | 12 passed, 0 failed |
| `node --test test/vectors/vectors.test.mjs` | 11 passed, 0 failed |
| `node --test test/places/places.test.mjs` | 7 passed, 0 failed |
| `node --test test/services/services.test.mjs` | 9 passed, 0 failed |
| `node --test test/transport/pack.test.mjs` | 26 passed, 0 failed; Python interoperability passed |
| `node --test test/site/site.test.mjs` | 7 passed, 0 failed |
| `PST_REQUIRE_COMPILED=1 node --test test/ops/*.test.mjs` | 162 passed, 0 failed |
| `node --test test/deploy/*.test.mjs` | 7 passed, 0 failed |
| `forge script script/Sepolia.s.sol:SepoliaRehearsal --offline --chain-id 11155111 --no-isolate` | exit 0; local simulation only |
| `node test/site/browser.mjs` | exit 1 before tests; 0 passed, 0 failed; Playwright missing |
| `node test/transport/browser.mjs` | exit 1 before tests; 0 passed, 0 failed; Playwright missing |

The Foundry suite counts were: PlaceAccounts 11, collection Place 12, Exhaustion 2, Receipt 6, Wallet 9, DeployRehearsal 10, PlaceRecords 8 and ProofCompatibility 7; each had 0 failures. `node test/site/browser.mjs` and `node test/transport/browser.mjs` each exited 1 before tests because this machine has no Playwright package (`ERR_MODULE_NOT_FOUND`). Their Chromium behavior remains untested here. `forge build` emitted lint warnings, including reentrancy and typecast warnings in the account, collection and standalone records code; the build and test commands still exited 0. An independent audit and live chain behavior remain unproven.

## Sepolia release steps

1. Freeze and review the exact commit and `foundry.toml` settings. Run the offline commands above. Regenerate `tools/tree/sepolia-groups.json` from the two lists with `node tools/tree/generate.mjs --individuals tools/tree/sepolia-addresses.json --organisations tools/tree/sepolia-addresses.json --out "$TREE_OUTPUT" --allow-shared` and compare the output byte for byte with the committed bundle. Both roots and both empty proofs must match. `TREE_OUTPUT` is a new review file.
2. Obtain the owner's approved founder address separately from the treasury. Set `FOUNDER` to it and `RELEASE_DIR` to an existing review directory. Run `node tools/deploy/export.mjs --founder "$FOUNDER" --out "$RELEASE_DIR/launch-inputs.json"`. Another reviewer repeats with `node tools/deploy/export.mjs --founder "$FOUNDER" --expect "$RELEASE_DIR/launch-inputs.json"`. The 96-byte constructor encoding is individuals root, organisations root, then founder. The exporter checks the local artifact, sources, compiler settings and code-size limits; [deployment rehearsal](docs/deploy.md) documents the gas estimate. These steps do not broadcast.
3. The authorized operator chooses and reviews direct creation or a factory route, then sends the transaction outside this repository. Keep the deployment block free of claims and transfers. Record the actual transaction hash and Place address. For factory creation, record the factory and a creation JSON file with the exact constructor bytes, creator and CREATE nonce or CREATE2 salt as described in [verifier inputs](ops/README.md#constructor-and-proof-inputs).
4. After at least 12 confirmations, verify the mined deployment with a public HTTPS Sepolia provider that supports canonical EIP-1898 block-hash reads at the deployment block and its parent. The verifier makes more than 6,000 reads and may require archive state. Supply the actual values to this **read-only** command:

   ```sh
   node ops/verify-deployment.mjs --rpc-url "$SEPOLIA_RPC_URL" \
     --tx "$DEPLOY_TX" --contract "$PLACE" --founder "$FOUNDER" \
     --artifact out/Place.sol/Place.json --tree tools/tree/sepolia-groups.json
   ```

   Use `--deployer ADDRESS` to require a transaction sender. For factory creation add `--factory ADDRESS --creation FILE`, and add `--creator ADDRESS` if that actor differs from the factory. `--confirmations N` changes the default depth of 12. Verification alone writes nothing. The verifier checks the chain, source-derived runtime, constructor and both mint logs, all 3,000 owners, both root getters and proof paths, royalties, selected token JSON and SHA-256 receipts.
5. Repeat the verified command with `--site site --out "$RELEASE_DIR/sepolia"` to produce the static site plus `deployment.json`, `proofs.json`, `receipt.json` and evidence. The output directory must be new. Repeat against an independent provider with a different new output directory, compare the evidence and packaged files, review the explorer links and test the site with the real handoff before any publication. The viewer shows the SHA-256 receipt of every place it displays. Update the status table only after a real, verified receipt exists.

For chain 1, follow [docs/mainnet.md](docs/mainnet.md). The present verifier and site are Sepolia specific.
