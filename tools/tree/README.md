# PST allowlist tree

Generate a deterministic proof bundle for the PST claim contract. This component runs offline with Node.js 20 or newer and has no install step.

```sh
node tools/tree/generate.mjs INPUT OUTPUT
node --test tools/tree/tree.test.mjs
```

`INPUT` is a JSON array of 1 through 3000 Ethereum addresses. Addresses must have `0x` plus 40 hex digits. Lowercase and uppercase addresses are accepted; mixed-case addresses must have a valid EIP-55 checksum. The zero address, invalid encodings, and duplicates regardless of case are rejected. The CLI writes nothing if validation fails. It exits 2 for incorrect usage and 1 for invalid input or an I/O error.

`OUTPUT` is UTF-8 JSON with a final newline:

```json
{
  "root": "<0x-prefixed lowercase bytes32>",
  "proofs": {
    "<lowercase address>": ["<0x-prefixed lowercase sibling bytes32>"]
  }
}
```

Keys appear in ascending address-byte order. Each leaf is exactly `keccak256(abi.encodePacked(address))`, a single Keccak-256 of 20 bytes. Adjacent nodes are concatenated in ascending `bytes32` order and hashed. An unpaired last node advances unchanged to the next level. Proofs contain the siblings encountered from leaf to root, with no entry for a promoted odd tail. The generator folds every proof separately against the root before it writes the file. This is the sorted-pair format used by the [Allowlist Claim reference](https://github.com/identity-md-launches/launch-419-allowlist-claim-small-value-free). It is not SHA3-256 and does not use double-hashed or ABI-padded leaves.

## Checked vectors

```sh
node tools/tree/generate.mjs tools/tree/sepolia-addresses.json tools/tree/sepolia.json
node tools/tree/generate.mjs tools/tree/five-member-addresses.json tools/tree/five-member.json
cast keccak 0x4e0fa57bde726079356537e2f34d671e9f41adbc
```

The Sepolia input contains the sole test allowlist member, `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc`. Its root is `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8`, and its proof is `[]`. The named five-member vector is test data for Solidity and browser integration. Its root is `0x4b6066360670c0b5703353d0c502f33684525e229cd01729deb0d74a80dd0995`; `five-member.json` gives the exact proof for each member. Four of those addresses form the even-tree test vector with root `0x3550b4f5791c93f1ba17171bad3f3bbf655ab0bc7658920c461d731e5e04298a`. These roots and the Sepolia leaf were also calculated with `cast keccak` independently of the JavaScript implementation.

For a claim site, look up the connected address after lowercasing it, pass its proof to the claim transaction, and use the exact root committed to the contract. The five-member file is only a fixture; `sepolia.json` is the supplied Sepolia test bundle. A future mainnet allowlist requires its own reviewed input and freshly generated bundle.

## Two pools

`Place` has two independent allowlists, individuals and organisations, each its own single-tree with its own root. Generate both at once:

```sh
node tools/tree/generate.mjs --individuals INDIVIDUALS --organisations ORGANISATIONS --out OUT [--allow-shared]
```

`INDIVIDUALS` and `ORGANISATIONS` are each a JSON array in the `INPUT` format above: 1 through 1470 addresses, no duplicates within a list. An address in both lists is rejected unless `--allow-shared` is given. On any failure the CLI writes nothing and exits 1 (or 2 for incorrect usage, as above).

`OUT` is UTF-8 JSON with a final newline:

```json
{
  "individuals": { "root": "<0x-prefixed lowercase bytes32>", "proofs": { "<lowercase address>": ["..."] } },
  "organisations": { "root": "<0x-prefixed lowercase bytes32>", "proofs": { "<lowercase address>": ["..."] } }
}
```

Each half is exactly the single-tree `generateTree` shape and is folded and checked the same way; the two trees are otherwise unrelated, so a proof for one pool's root never verifies against the other's. The `generateGroups` export in `tree.mjs` is the same check and generation, usable directly from Node without the CLI.

`tools/tree/sepolia-groups.json` is the committed Sepolia test bundle: the sole test member, `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc`, is in both pools via `--allow-shared`, and each pool's root equals the single-member Sepolia root above. On Sepolia both `Place` roots are set to that one root, so the test member can claim the first individual id (61) and the first organisation id (1531).

For mainnet, start from two reviewed address lists, one per pool, each deduplicated and checksummed by its reviewers, with no address appearing in both lists (or, if an address is deliberately a member of both pools, pass `--allow-shared` deliberately and record why). Run:

```sh
node tools/tree/generate.mjs --individuals mainnet-individuals.json --organisations mainnet-organisations.json --out mainnet-groups.json
```

Commit the two input lists and `mainnet-groups.json` for audit, deploy `Place` with `individualsRoot_` and `organisationsRoot_` set to the two roots in that file, and have the claim site read each connected address's proof from the matching half of the committed bundle.

## Keccak source

The vendored Keccak implementation is the ESM source from [`@noble/hashes` v1.8.0](https://www.npmjs.com/package/@noble/hashes/v/1.8.0), an audited, zero-dependency package. The included files are `sha3.js`, `utils.js`, `_u64.js`, `_assert.js`, and `crypto.js`. They came from the [npm tarball](https://registry.npmjs.org/@noble/hashes/-/hashes-1.8.0.tgz). The only change is the `utils.js` import of `crypto.js`, made relative so this subset loads without installing a package. The upstream MIT license is at [vendor/noble/LICENSE](vendor/noble/LICENSE).
