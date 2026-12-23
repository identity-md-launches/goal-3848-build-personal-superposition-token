# Mainnet release README (Ethereum chain 1)

The [P$T design](https://pds.ein.place/drop/launch-20261223/pst-spec.md) describes a larger product than this drop implements. Chain 1 has no approved release inputs, deployment or receipt here. The present `ops/verify-deployment.mjs` and `site/` are Sepolia specific; a mainnet release requires reviewed code and separate evidence before use. `Place` fixes the treasury at compile time, while the founder and two roots are constructor inputs. No address should be inferred from a test fixture.

## Freeze the two lists

The two pools each hold 1,470 places. A shorter list leaves unused inventory because each address can claim only once in its pool. Document that decision before approval. The roots are immutable and the contract has no way to reassign spare capacity between groups.

1. Obtain the individuals' and organisations' chain-1 address lists directly from their authorized owners, with provenance, a freeze time and named reviewers. Each list must have 1–1,470 distinct, valid, nonzero Ethereum addresses. Resolve ambiguous, mistyped, inaccessible and contract-account entries with the list owners. Membership is by address alone: the leaf is `keccak256(abi.encodePacked(address))`, with sorted sibling pairs. One valid caller may take one next place in **each** group only if intentionally present in both lists. A proof never reserves an ID.
2. Reject duplicates within a list and return discrepancies to the owners. Freeze both reviewed JSON arrays and record their digests. Give two reviewers independent copies. Each reviewer sets the two list variables to the corresponding frozen files and chooses a fresh output file for `TREE_BUNDLE`. Run from the repository root in separate clean checkouts.

   ```sh
   node tools/tree/generate.mjs --individuals "$INDIVIDUALS_LIST" \
     --organisations "$ORGANISATIONS_LIST" --out "$TREE_BUNDLE"
   ```

3. Keep the default overlap rejection. Use `--allow-shared` only for explicitly approved dual membership and compare the entire intersection with the approval. Independently verify every address and proof against its own root using the [proof vectors](vectors.md) as a cross-check. Compare counts, roots, proof maps and complete output bytes. Require two nonzero production roots, reject the Sepolia root in either position and investigate identical roots or swapped groups. Obtain written sign-off on both labeled roots. Repeat after any list change.

## Confirm recipients and isolate test data

Have the owner of the **founder account** confirm the chain-1 founder address and control path. That address immediately owns IDs 1–60 and never claims them. Have the owner of the **treasury account** independently confirm the royalty recipient and its control path. `src/Place.sol` currently hardcodes `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc` as treasury; a different approved mainnet treasury requires a new contract build, test and audit before release. Do not equate treasury, founder, deployer or group membership by default.

Never import the shared Sepolia member as a production entitlement. Both singleton trees give that one address an empty proof in each pool. The leaf contains neither chain ID nor group, so copying the roots would let that address claim in both groups on mainnet and exclude everyone else. A treasury role grants no eligibility. `tools/tree/sepolia-groups.json` and `tools/tree/sepolia-addresses.json` are test inputs, and the former must never become chain-1 constructor input. The [Sepolia viewer](../site/README.md) checks chain 11155111, the singleton roots and their sole proof. Reusing the Sepolia site files or a packaged Sepolia release would misstate chain identity, eligibility and receipt. A chain-1 viewer needs its own reviewed configuration and tests against the actual chain-1 deployment. No verified ID-to-art assignment or licensed art ships here; do not describe the catalogue as a resolved token assignment.

## Audit, size and gas gate

Commission an independent audit of the exact source commit, compiler configuration, dependencies and construction route. Include pool isolation, proof replay and sell-out, founder allocation and transfers, account activation and cycle checks, ERC-1271 signatures, receiver reentrancy, ordered metadata, changing receipts and the fixed royalty. Triage the Foundry lint warnings, record each finding's disposition, and rerun all offline suites after any fix. `src/records/PlaceRecords.sol` is standalone and is not inherited by Place; it currently requires a nonzero claimant and therefore cannot be assumed to support founder places without further work.

`forge build --offline --sizes` on this checkout reports Place runtime 17,693 bytes, 6,883 below EIP-170, and creation code 18,322 bytes. Three constructor words make init code 18,418 bytes, below EIP-3860's 49,152-byte limit. The current [Sepolia rehearsal](deploy.md) reports about 3,974,367 gas for direct creation and 3,985,339 for the simulated factory route; each empty-proof claim with account creation is about 1.67 million gas in local tests. These are measurements of this build and fixture, not a chain-1 gas quote. Rebuild the approved artifact, remeasure with the real constructor, actual proof depths and route, account for factory deployment separately, and approve a fee and gas limit before any transaction.

## Mainnet verifier and approval gate

**Release blocked until a chain-1 profile exists.** The rehearsal script and `tools/deploy/export.mjs` use Sepolia fixtures. Prepare and independently review chain-1 construction data from the approved artifact. Append the individuals root, organisations root and left-padded founder in that order. Compare all 96 argument bytes and the full init-code digest before signing.

The current verifier's `SEPOLIA` profile in `ops/lib/verify.mjs` pins chain 11155111, its genesis, explorer, treasury, both singleton roots and proof set. `ops/verify-deployment.mjs` accepts only that profile. A reviewed mainnet implementation must add an **explicit chain-1 selection** with a verified mainnet genesis and explorer, approved treasury and founder, both independently approved roots and full proofs. It must reject the Sepolia bundle and chain, keep direct and factory creation checks, verify the two `ConsecutiveTransfer` allocations, runtime immutables, full inventory, both counters and proof views, ERC-2981 and SHA-256 metadata receipts at the deployment block. Extend `test/ops/` and `test/deploy/` for the chain-1 profile and its negative cases. Do not call the existing command a mainnet verifier until this work is reviewed and tested.

Have the owner and release operator approve in writing the exact commit and artifact digest, compiler settings, two input-list digests and roots, founder, treasury, 96-byte constructor encoding, direct or factory route, deployer, gas cap, verifier profile and site build. Keep keys out of this repository. A factory release also needs its real creator, salt or nonce and construction evidence; use the [verifier input format](../ops/README.md#constructor-and-proof-inputs) when extending the verifier. Any changed input restarts approval.

## Release and checks after it

The approved operator checks chain ID 1, destination or direct creation, zero value and exact data on the signing device before sending. Keep the deployment block free of claims and transfers so its closing state matches the constructor. Capture the transaction hash, collection address and block hash. Wait for the approved finality depth, then run the reviewed chain-1 verifier against two independent providers with historical block state. Check the actual transaction and receipt, canonical block, constructor args, bytecode, both mint events, all owners 1–3000, founder balance 60, collection balance 2,940, royalty recipient and `salePrice / 50` rounding, and initial metadata receipts. Expect next IDs 61 and 1531, unused claim flags, null bound keys throughout and null holders for the two pools. Sample both sides of each allocation boundary and ID 3000 for byte-exact receipt checks. Compare provider results and verify source on a chain-1 explorer. Retain the mined evidence and approved artifact together; an offline rehearsal is not a receipt.

Package the chain-1 viewer from its newly reviewed source, chain-1 deployment facts and chain-1 proof bundle. Check its displayed chain, contract, founder, roots and receipt against independent reads. Test both claim paths with consenting eligible members and check each assigned ID, `Claimed` log, one-claim replay refusal, and post-transfer owner and receipt changes; record the actual outcomes before announcing. Monitor reorgs, claims, account control and site availability after release. Pause announcements or claims in the user interface if canonical evidence diverges. The contract has no admin pause, so an incident plan must account for that limit.

## Design coverage at this commit

The status below refers to the [numbered design text](https://pds.ein.place/drop/launch-20261223/pst-spec.md), not to a promised release. “Partly built” means a repository component covers some stated behavior; it does not establish a live service or owner authorization.

| Design section | Status | Built path or missing input |
| --- | --- | --- |
| 1. Product in one paragraph | Partly built | `src/Place.sol` and `src/accounts/` supply places and token accounts; geometry, live fungible market and mesh binding are missing. |
| 1b. Wallet and cypher | Partly built | `src/accounts/` implements token account control and signatures; `site/lib/pack.js` and `site/lib/places.js` are optional modules. VECTOR address assignment and live mesh integration are missing. |
| 1c. Research lineage and non-destruction | Partly built | `src/accounts/` checks control epochs and ownership cycles; `src/records/PlaceRecords.sol` is standalone. Integrated DID/PDS association, recovery and live authentication are missing. |
| 2. Aperiodic line | Partly built | `site/lib/places.js` has a catalogue and pinned-manifest resolver; verified per-ID mapping, art files, licensing and trusted pins are missing. |
| 3. Superposition and collapse | Partly built | `src/Place.sol` has unclaimed inventory, claim binding and `$PLACE` 1; `site/lib/services.js` defaults `$CURRENT` to unavailable. No live quote, fungible market or purchase flow exists. |
| 4. Bound P$T back end | Partly built | `receiptOf` in `src/Place.sol` and accounts in `src/accounts/` exist. Mesh resolution, full content-addressed chain history, verified service terms, provisioning and D@ governance activation are missing. |
| 5. Economics | Partly built | `src/Place.sol` has two free Merkle pools, fixed unit and ERC-2981; public rounds, payments, `$CURRENT` source and proceeds rails are missing. |
| 6. Launch sequence | Partly built | `tools/tree/`, `script/Sepolia.s.sol`, `ops/` and `site/` rehearse a drop. Owner invitations, party, verified Sepolia receipt, sale and growing line are missing. |
| 7. Drop specification | Partly built | The five rows below separate implemented issuance from missing content and services. |
| 7. Piece files | Not built | No manifest-pinned SVG set or approved per-ID art assignment is in this repository. |
| 7. Token schema | Partly built | `src/Place.sol` emits `name`, null `tile_id`, owner/null `holder_address`, null `words`, `place_value: 1` and claimant/null `bound_key`, plus `id`, `chainId`, `collection`; real tile and words data are missing. |
| 7. Two-tree Merkle drop | Built | `src/Place.sol`, `tools/tree/tree.mjs`, `tools/tree/generate.mjs`, `test/collection/Place.t.sol` and `test/vectors/` implement founder 60, individuals 1,470 and organisations 1,470 with separate roots and claim paths. Chain-1 lists and approval remain missing. |
| 7. Claim page | Partly built | `site/` handles Sepolia proofs, claims and SHA-256 receipts; chain-1 handoff and a live mesh source are missing. |
| 7. Mesh back end | Not built | No live einmesh resolver, tile address service or automatic provisioning input is connected. |
