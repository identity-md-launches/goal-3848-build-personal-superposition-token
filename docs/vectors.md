# Place proof compatibility

Run these offline from the repository root with Node 22 and Foundry with solc 0.8.26 cached. The tests use the existing vendored hash implementation and local ops code. No install, RPC, FFI or Solidity file access is needed.

```sh
node --test test/vectors/vectors.test.mjs
forge test --offline --out test/scratch/out --cache-path test/scratch/cache --match-path test/vectors/ProofCompatibility.t.sol
forge fmt --check test/vectors
node --test tools/tree/tree.test.mjs
```

The new suites passed 9 Node tests and 6 Foundry tests. Formatting passed and the separate existing generator suite passed 8 tests. No tests failed or skipped.

## Inputs and roots

| Input under tools/tree | Root | Siblings per address in sorted order |
| --- | --- | --- |
| sepolia-addresses.json | `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8` | 0 |
| First four sorted addresses from five-member-addresses.json | `0x3550b4f5791c93f1ba17171bad3f3bbf655ab0bc7658920c461d731e5e04298a` | 2, 2, 2, 2 |
| All of five-member-addresses.json | `0x4b6066360670c0b5703353d0c502f33684525e229cd01729deb0d74a80dd0995` | 3, 3, 3, 3, 1 |

Only the singleton applies to Sepolia (11155111). Its sole claimant is treasury `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc` with proof `[]`. Both larger trees are test fixtures only.

The generator normalizes addresses, rejects duplicates and sorts by address bytes before hashing. Each leaf is one Ethereum Keccak-256 over the 20 bytes of the address. At each level, concatenate the smaller bytes32 first and hash the 64 bytes. An unpaired node advances unchanged. The fifth address advances twice and needs only the four-member root as its sibling. Fold proofs from leaf to root without sorting the list of levels.

## What the checks establish

Node compares generated bundles to sepolia.json and five-member.json, runs all ten paths through ops/lib/inputs.mjs `parseTree(bundle, 11155111)`, and checks the fold using ops Keccak and the generator's verifier. It renders test/vectors/PlaceVectors.sol in memory and compares the complete source on every normal run. After an intentional fixture change, regenerate with `node test/vectors/vectors.test.mjs --write`, review the diff and rerun both suites.

Foundry exercises the fixed paths against src/Place.sol. The item specifies address-only eligibility even though section 7 of the launch spec describes claimant and piece together. The same proof can receive ID 1 or 5 depending on claim order. `claim(bytes32[])` assigns the next ID to the caller.

A padded or double-hashed singleton root, substituted caller, swapped levels or one changed sibling bit fails both Node verifiers. Place returns false from `isAllowed` and reverts with `InvalidProof` on claim. Duplicate addresses are rejected at input time. After transfer the original claimant remains a member but gets `AlreadyClaimed` on replay. The recipient can still use its own proof for the next ID.

These are local simulations. The chain ID does not enter the leaf and the JSON fixtures omit chainId. The tests establish no deployment or live root.
