# Sepolia deployment rehearsal for `src/Place.sol:Place`

This prepares the launch inputs and simulates the deployment. It does not deploy: nothing here holds a key, broadcasts,
reaches an RPC endpoint or writes a receipt. **No Sepolia deployment, address, transaction or receipt exists because of
this rehearsal.** Launch configuration (factory, salt, deployer, fees) belongs to the release workflow.

## The one deployment

| Field | Value |
|---|---|
| Contract | `src/Place.sol:Place` |
| Chain | Sepolia, 11155111 |
| Constructor | `Place(bytes32 root_)`, nonpayable, value 0 |
| `root_` (also the ABI-encoded argument) | `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8` |
| Compiler | solc 0.8.26, cancun, optimizer on with 200 runs, no via-IR, `bytecode_hash = "none"`, `cbor_metadata = false`, no libraries |

There is no initializer, sale, pool or separate token. The root is `keccak256(abi.encodePacked(treasury))`, so the sole
member `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc` claims with proof `[]`. The treasury is a constant in the contract.

## Repeat with the final artifact

Run on a clean checkout of the frozen, integrated commit. Needs Foundry (checked with 1.9.0), a local solc 0.8.26 and
Node 22. No packages to install.

```sh
forge build --force --offline
forge test --offline
node --test 'test/deploy/*.test.mjs'          # needs the build above
forge script script/Sepolia.s.sol:SepoliaRehearsal --offline --chain-id 11155111 --no-isolate
node tools/deploy/export.mjs --out "$RELEASE_DIR/launch-inputs.json"   # outside the repository; refuses to overwrite
node tools/deploy/export.mjs --expect "$RELEASE_DIR/launch-inputs.json" # fails unless byte-identical
```

Reviewers regenerate the file on their own checkout and pass the approved copy to `--expect`. The export is a generated
product: do not commit it. Keep `out/Place.sol/Place.json` from the same build for
[`ops/verify-deployment.mjs`](../ops/README.md).

`forge script` must keep `--no-isolate`. Without it, the script's `createGas` also contains the intrinsic cost, so
`transactionGas` counts that cost twice. Leave off `--chain-id` and the guard fails with `WrongChain(31337)`.

## Interfaces

`script/Sepolia.s.sol`:

- `SepoliaRehearsal.guard(root)` reverts `WrongChain(actual)` or `WrongRoot(actual)`.
- `deployDirect(root)` and `deployViaFactory(factory, root)` run the guard, then construct.
- `run()` guards, simulates both routes and returns sizes and gas estimates, not addresses.
- `RehearsalFactory.deploy(salt, initCode)` is a CREATE2 stand-in. It is **not** the launch factory, and
  `REHEARSAL_SALT` is not a launch salt.

The guard protects these rehearsal functions only. `Place` itself accepts any non-zero root on any chain, so a release
workflow that deploys the artifact by another path must check chain and root itself.

`tools/deploy/export.mjs [--artifact FILE] [--tree FILE] [--out FILE] [--expect FILE]` prints JSON
(`schema: "pst-launch-inputs@1"`) and exits 1 on any refusal. Defaults are `out/Place.sol/Place.json` and
`tools/tree/sepolia.json`.

| Export field | Use |
|---|---|
| `contractName`, `source`, `chainId`, `compiler`, `deployments` | The release workflow's manifest |
| `constructor.encodedArgs` | `constructorArgs` in the verifier's creation file |
| `creationCode`, `initCode` | Length, keccak256 and SHA-256, without and with the argument |
| `runtimeTemplate` | Build runtime with immutables zeroed; **not** the deployed code hash |
| `sources` | keccak256 of every compiled source |
| `abi`, `abiSha256` | The ABI to review; the hash covers its compact JSON |

It refuses a tree other than the singleton, another target, compiler or setting, linked libraries, another constructor
shape, code over the EIP-170/EIP-3860 limits, and an artifact whose source hashes differ from the checkout. It trusts
the artifact's bytecode to come from those sources, so always export right after `forge build --force`.

## Gas and code size

Measured on the sources this item started from. **Repeat after integration**; these change with the contract.

| | Direct CREATE | Simulated factory CREATE2 |
|---|---:|---:|
| Creation code / with argument (bytes) | 6,489 / 6,521 | same |
| Runtime (bytes, limit 24,576) | 6,260 | 6,260 |
| Creation or factory call gas | 1,334,338 | 1,338,259 |
| Transaction intrinsic and calldata gas | 124,352 | 125,248 |
| Estimated transaction gas | 1,458,690 | 1,463,507 |
| `cast estimate` on local anvil (chain 31337, nothing sent) | 1,456,751 | 1,481,347 |

The factory column assumes a factory that takes the init code as calldata. A real launch factory may add bookkeeping,
events or access checks; estimate against it before setting a gas limit. Factory deployment cost is not included.

## Two different factories

| | External launch factory | Wallet creation on claim |
|---|---|---|
| What it creates | The `Place` collection, once | A `PlaceAccount` wallet per claimed id |
| Contract | Chosen by the release workflow (`RehearsalFactory` only imitates it) | `src/accounts/PlaceAccountFactory.sol`, callable only by its collection |
| Evidence | Deployment transaction, factory, CREATE2 creator and salt, or CREATE nonce, checked by `ops/verify-deployment.mjs --factory --creation` | `AccountActivated` and `accountOf(id)` in later claim transactions |
| Status here | Simulated only | **Not wired into `Place`** at these sources; a claim creates no wallet |

Claim evidence never proves the deployment, and deployment evidence never shows that a wallet exists. If integration
makes `Place` inherit `PlaceAccounts`, the constructor will also create the account factory, raising size and gas.
Re-run everything above; the export picks up the new sources and ABI.
