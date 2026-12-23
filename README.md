# P$T place drop

**Sepolia (11155111) is pending.** There is no verified deployment to link yet. For Ethereum chain 1, see the [mainnet release checklist and design coverage](docs/mainnet.md).

This repository rehearses the [Personal Superposition Token drop](https://pds.ein.place/drop/launch-20261223/pst-spec.md). The ERC-721 collection `place` (P$T) creates all 3,000 places at deployment.

| Allocation | IDs | Initial holder | How to receive a place |
| --- | --- | --- | --- |
| Founder (2%) | 1–60 | Founder | At deployment only, never claimed |
| Individuals (49%) | 61–1530 | Collection | `claimIndividual(bytes32[])` |
| Organisations (49%) | 1531–3000 | Collection | `claimOrganisation(bytes32[])` |

Each successful claim gives the caller the **next available ID in that pool**. A proof reserves no ID. Each address can claim once per eligible group, even if it later transfers the place. Claims cost only network gas. Transfers carry no collection fee. ERC-2981 reports `salePrice / 50` (2%, rounded down) to the fixed treasury `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc`.

## Contract and receipt checks

`Place(bytes32 individualsRoot_, bytes32 organisationsRoot_, address founder_)` rejects either zero root, a zero founder or the collection itself as founder. It calls no other contract. It emits `ConsecutiveTransfer(1,60,zero,founder)` and `ConsecutiveTransfer(61,3000,zero,collection)`. Read back `founder()` and both roots before enabling claims.

| Check | Individuals | Organisations |
| --- | --- | --- |
| Root | `individualsRoot()` | `organisationsRoot()` |
| Membership only | `isIndividual(address,bytes32[])` | `isOrganisation(address,bytes32[])` |
| Already used | `claimedIndividual(address)` | `claimedOrganisation(address)` |
| Next ID | `nextIndividualId()` | `nextOrganisationId()` |

Hash the caller's 20 bytes once with `keccak256(abi.encodePacked(address))`. Fold each sibling in proof order by hashing the smaller bytes32 followed by the larger. Check membership, the caller's flag and the pool boundary separately. Both claim paths emit `Claimed(address,uint256)` and can revert with `InvalidProof`, `AlreadyClaimed` or `SoldOut`. Use the mined event for the assigned ID because another claim can advance the counter.

`tokenURI(id)` contains base64 JSON with keys in this order: `id`, `chainId`, `collection`, `name`, `tile_id`, `holder_address`, `words`, `place_value`, `bound_key`. Tile and words are currently null, place value is 1, the holder is null while the collection holds the place, and the bound key is the original claimant or null. `receiptOf(id)` is SHA-256 of the decoded JSON bytes. A change of holder changes that receipt. A token account is created on claim; the current owner can activate one for a founder place. [Account details](docs/accounts.md) describe its separate control rules.

Compare `receiptOf(id)` with the SHA-256 of the exact base64-decoded bytes at the same block. Reformatting the JSON can change the digest. After a transfer, check `ownerOf(id)` against the new holder and `claimantOf(id)` against the original claim. Founder places have no claimant.

## Sepolia fixture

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

Run from the repository root with Foundry, cached solc 0.8.26 and Node 22 or later. These commands use the checkout's existing dependencies and settings. On integrated commit `d3127e3`, **65 Foundry and 241 Node tests passed**, with zero failures or skips. The transport suite exercised Python 3 with `cryptography`. The two optional browser runners require Playwright and Chromium and are outside those totals.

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
3. The authorized operator chooses and reviews direct creation or a factory route, then checks chain 11155111, the exact init code and zero value before signing outside this repository. Keep the deployment block free of claims and transfers. Record the actual transaction hash and Place address. For factory creation, record the factory and prepare the [creation JSON](ops/README.md#constructor-and-proof-inputs). Both methods require `method` and `creator`. For `create2`, include the actual 32-byte `salt` and set `constructorArgs` to the exported `constructor.encodedArgs`. For `create`, include the integer `nonce` and use a provider supporting `debug_traceTransaction` with `callTracer`.
4. At the default depth of 12 blocks including the deployment block, verify the mined deployment with a public HTTPS Sepolia provider that supports canonical EIP-1898 block-hash reads at the deployment block and its parent. The verifier makes more than 6,000 reads and may require archive state. Supply the actual values to this **read-only** command:

   ```sh
   node ops/verify-deployment.mjs --rpc-url "$SEPOLIA_RPC_URL" \
     --tx "$DEPLOY_TX" --contract "$PLACE" --founder "$FOUNDER" \
     --artifact out/Place.sol/Place.json --tree tools/tree/sepolia-groups.json
   ```

   Use `--deployer ADDRESS` to require a transaction sender. For factory creation add `--factory ADDRESS --creation FILE`, and add `--creator ADDRESS` if that actor differs from the factory. `--confirmations N` changes the default depth of 12. Verification alone writes nothing. Stop on exit 1 (verification, RPC or write failure) or 2 (invalid inputs). The verifier checks the chain, source-derived runtime, constructor and both mint logs, all 3,000 owners, both root getters and proof paths, royalties, selected token JSON and SHA-256 receipts.
5. Repeat the verified command with `--site site --out "$RELEASE_DIR/sepolia"` to produce the static site plus `deployment.json`, `proofs.json`, `receipt.json` and evidence. The output directory must be new. Repeat against an independent provider with a different new output directory, compare the evidence and packaged files, review the explorer links and test the site with the real handoff before any publication. The viewer shows the SHA-256 receipt of every place it displays. Update the pending status only after a real, verified receipt exists.
6. Once verified, have the test member exercise `claimIndividual([])` and `claimOrganisation([])` with zero value. Confirm IDs 61 and 1531, the corresponding flags, next IDs 62 and 1532, and both content receipts. Simulate replays to check `AlreadyClaimed` without sending another transaction.
