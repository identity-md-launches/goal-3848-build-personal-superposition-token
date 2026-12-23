# Place proof compatibility

Run these offline from the repository root with Node 22 and Foundry with solc 0.8.26 cached. The tests use the existing vendored hash implementation and local ops code. No install, RPC, FFI or Solidity file access is needed.

```sh
node --test test/vectors/vectors.test.mjs
forge test --offline --out test/scratch/out --cache-path test/scratch/cache --match-path test/vectors/ProofCompatibility.t.sol
forge fmt --check test/vectors
node --test tools/tree/tree.test.mjs
```

The suites hold 11 Node tests and 7 Foundry tests.

## Inputs and roots

| Input under tools/tree | Root | Siblings per address in sorted order |
| --- | --- | --- |
| sepolia-addresses.json | `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8` | 0 |
| First four sorted addresses from five-member-addresses.json | `0x3550b4f5791c93f1ba17171bad3f3bbf655ab0bc7658920c461d731e5e04298a` | 2, 2, 2, 2 |
| All of five-member-addresses.json (`odd`) | `0x4b6066360670c0b5703353d0c502f33684525e229cd01729deb0d74a80dd0995` | 3, 3, 3, 3, 1 |
| Three addresses written in vectors.test.mjs (`organisations`) | `0x4f62aca4d711daae3bd1b66d5b97501f87d0e4c1a11c047c9f7cfc9044adf215` | 2, 2, 1 |

Only the singleton applies to Sepolia (11155111), where it is the root of both groups. Its sole claimant is treasury `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc` with proof `[]`. The larger trees are test fixtures only. `odd` and `organisations` share one address, the last of `odd`, to cover a member of both groups.

The generator normalizes addresses, rejects duplicates and sorts by address bytes before hashing. Each leaf is one Ethereum Keccak-256 over the 20 bytes of the address. At each level, concatenate the smaller bytes32 first and hash the 64 bytes. An unpaired node advances unchanged. The fifth address advances twice and needs only the four-member root as its sibling. Fold proofs from leaf to root without sorting the list of levels.

## What the checks establish

Node compares generated bundles to sepolia.json and five-member.json, and checks the fold of all thirteen paths using ops Keccak and the generator's verifier. It renders test/vectors/PlaceVectors.sol in memory and compares the complete source on every normal run. After an intentional fixture change, regenerate with `node test/vectors/vectors.test.mjs --write`, review the diff and rerun both suites.

Foundry exercises the fixed paths against src/Place.sol. Eligibility is by address alone. `claimIndividual(bytes32[])` and `claimOrganisation(bytes32[])` assign the next id of their own pool to the caller, so the same proof can receive id 61 or 65 depending on claim order. Every `odd` proof is refused by the organisations' pool and every `organisations` proof by the individuals' tree. The shared address takes one place from each pool with its two different proofs.

A padded or double-hashed singleton root, substituted caller, swapped levels or one changed sibling bit fails the Node verifier. Place returns false from `isIndividual` or `isOrganisation` and reverts with `InvalidProof` on claim. Duplicate addresses are rejected at input time. After transfer the original claimant remains a member but gets `AlreadyClaimed` on replay. The recipient can still use its own proof for the next ID.

These are local simulations. The chain ID does not enter the leaf and the JSON fixtures omit chainId. The tests establish no deployment or live root.
