# Sepolia deployment rehearsal for Place

This workflow builds and reviews launch inputs offline. It produces no public transaction or deployment receipt.
The release operator supplies the approved founder explicitly to both tools. Neither tool infers it from the
treasury, deployer, factory or allowlist.

## Launch inputs

| Field | Value |
|---|---|
| Target | `src/Place.sol:Place` on Sepolia, chain 11155111 |
| Constructor | `Place(bytes32 individualsRoot_, bytes32 organisationsRoot_, address founder_)`, nonpayable, value 0 |
| Both test roots | `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8` |
| Treasury and sole test member of each group | `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc` |
| Compiler | solc 0.8.26, Cancun, optimizer 200 runs, via-IR off, bytecode hash and CBOR off, no linked libraries |

The founder receives IDs 1–60 at construction. The collection holds IDs 61–1530 for individuals and
1531–3000 for organisations. Each root is the packed address leaf of the treasury. On this test fixture
the member can call `claimIndividual([])` and `claimOrganisation([])` once each, receiving 61 and 1531
if first in each pool. A proof reserves no ID. Keep the deployment block free of claims and transfers
so its closing state can be verified.

## Reproduce the export

Use a clean copy of the integrated commit with Foundry, local solc 0.8.26 and Node 22. Set `FOUNDER`
to the approved address and `RELEASE_DIR` to an existing review directory. No package install is needed.

```sh
forge build --force --offline
forge test --offline
PST_REQUIRE_COMPILED=1 node --test test/ops/*.test.mjs test/deploy/*.test.mjs
forge script script/Sepolia.s.sol:SepoliaRehearsal --offline --chain-id 11155111 --no-isolate
node tools/deploy/export.mjs --founder "$FOUNDER" --out "$RELEASE_DIR/launch-inputs.json"
node tools/deploy/export.mjs --founder "$FOUNDER" --expect "$RELEASE_DIR/launch-inputs.json"
```

The rehearsal script uses the treasury as its **test founder**. Its `guard(individualsRoot, organisationsRoot, founder)`
requires the test chain, both pinned roots and that fixture founder. `deployDirect` takes the same arguments.
`deployViaFactory` takes the rehearsal factory first. The script simulates both routes with a rehearsal salt.
If the approved founder differs, this script's gas estimate covers only its fixture. Place itself rejects either
zero root, a zero founder or the collection as founder. The operator must check the chain and approved inputs.

Keep `--no-isolate` to avoid double counting intrinsic gas. The two-pool rehearsal measured 18,418 bytes of
init code including arguments and 17,693 bytes of runtime. The direct estimate was 3,974,367 gas and the
simulated CREATE2 factory estimate was 3,985,339 gas. Repeat after integration and estimate against the real
factory before choosing a gas limit. The estimate excludes deploying that factory.

## Export interface

`node tools/deploy/export.mjs --founder ADDRESS [--artifact FILE] [--tree FILE] [--out FILE] [--expect FILE]`
uses `out/Place.sol/Place.json` and `tools/tree/sepolia-groups.json` by default.
The module exports `buildExport(artifact, groups, founder, rootDir?)`.
The command writes JSON to stdout or exclusively creates the requested file. A refusal exits 1.
Reviewers can regenerate the export on their own checkout with `--expect` for an exact comparison.

| Field in `pst-launch-inputs@1` | Use |
|---|---|
| `contractName`, `source`, `chainId`, `compiler` | Reviewed build and chain |
| `deployments[0].constructorArgs` | Individuals root, organisations root, founder address in order |
| `constructor.encodedArgs` | Exactly 96 bytes, two roots then the founder left-padded with 12 zero bytes |
| `creationCode`, `initCode` | Byte counts, Keccak-256 and SHA-256 before and after appending the arguments |
| `runtimeTemplate` | Runtime with immutable slots still zeroed |
| `sources` | Keccak-256 of each compiled source |
| `abi`, `abiSha256` | ABI and SHA-256 of its compact JSON |

The exporter checks both singleton trees, compiler settings, source digests, constructor types, links and
EIP-170/EIP-3860 limits. Build from reviewed sources first because the exporter trusts the artifact's bytecode.
Keep that same artifact for [verification and packaging](../ops/README.md). Use the same approved founder
and, for CREATE2, the full `constructor.encodedArgs` in the creation file. The verifier needs the actual
mined transaction and contract from the release workflow. Account activation is separate from deployment.
