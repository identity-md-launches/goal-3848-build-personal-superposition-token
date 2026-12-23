# P$T place accounts

This module provides one non-proxy token-bound wallet for each claimed place. It is self-contained Solidity 0.8.26, SPDX MIT, with no imported packages, registry, deployment, PDS login, DID assumption, or transfer fee. `test/accounts/PlaceAccounts.t.sol` supplies a minimal collection harness; it is not the launch ERC-721 or the allowlist implementation.

## Collection integration

Inherit `PlaceAccounts` and implement exactly these public views:

| View | Required meaning |
| --- | --- |
| `ownerOf(uint256)` | Current transferable ERC-721 seat owner; revert or return zero when burned/unavailable. |
| `claimantOf(uint256)` | Original claim key, set once and retained across transfer or burn. Zero before claim. This is history, never account authority. |
| `ownershipEpoch(uint256)` | Nonzero after mint and incremented on **every** ownership transition, including claim, transfer, recovery, and burn. Never reset on transfer back. |

For every claim and transfer, call `_checkRecipient(id, to)` **before** changing the owner. For a claim, then set the owner, original claimant, and incremented epoch; call `_activateAccount(id)` exactly once; only then invoke `onERC721Received` for a contract recipient. For a transfer, update owner and epoch before the receiver callback. The test harness follows this order. A collection that supports approval-based transfers must call `_checkRecipient` on those paths too. A collection that supports recovery or burn must increment the epoch and retain `claimantOf`; a disabled account reports unavailable control without erasing its binding.

The host collection deploys its own `PlaceAccountFactory` in the mixin constructor. Only that collection can call `deploy(id)`. The factory computes CREATE2 addresses from its immutable chain, collection, ID, salt, and account creation code. `accountOf(id)` returns the same predicted address before and after activation, independent of the claimant, transaction sender, or recipient. `isAccountActive(id)` is true after activation. Deployment reverts if repeated or if the live chain ID differs from the collection's deployment chain. The factory is a collection-owned deployer, not an ERC-6551 registry.

The drop on Sepolia uses chain ID **11155111**. This module has no treasury, allowlist, or root logic. The collection owns those concerns. A later mainnet collection would create its own factory and accounts on chain ID 1; Sepolia account addresses and signatures do not carry over. Never point a mainnet collection at a Sepolia factory.

## Public interfaces and compatibility

`PlaceAccount` implements the ERC-6551 account signatures `token()`, `state()`, and `isValidSigner(address,bytes)`, plus the ERC-6551 executable signature `execute(address,uint256,bytes,uint8)`. It supports ERC-165 discovery for those interfaces, ERC-1271, ERC-721 receiving, and ERC-1155 receiving. `execute` permits operation `0` (CALL) only. It can hold ETH, ERC-20, ERC-721, and ERC-1155 assets and pay arbitrary CALL targets. There is no delegatecall, upgrade proxy, arbitrary signer set, or external registry lookup. It is **ERC-6551-style**, not an account deployed by the canonical ERC-6551 registry; registry-based address derivation will give a different address.

`token()` returns the immutable `(tokenChainId, collection, tokenId)`. `binding()` returns `(tokenChainId, collection, tokenId, accountChainId, account, creator, implementation, salt, provenance)`. Here `creator` is the collection-owned factory, `implementation` is the concrete account itself, and there is no registry. The account also exposes `activationClaimant`, `activationOwner`, `activationEpoch`, and `activationBlock`. `provenance = keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", tokenChainId, collection, tokenId, account, creator, activationClaimant, activationOwner, activationEpoch, activationBlock))`. The salt is `keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", tokenChainId, collection, tokenId))`.

`control()` returns `(seatOwner, originalClaimant, epoch, available)`. It reports unavailable if either chain binding mismatches, the collection view reverts, or the owner, claimant, or epoch is zero. Only the current `ownerOf` seat controls execution or signatures. `claimantOf` is historical provenance and does not grant wallet authority. The separate personal identity or DID association must be implemented additively by a later component; transferring the seat does not transfer a person's identity. `owner()` returns zero when control is unavailable.

`state()` is `uint256(keccak256(abi.encode(currentEpoch, nonce)))`; it changes after an execution or ownership transition and is not a monotonic counter. The separate `nonce()` starts at zero and increments before each successful CALL. `isValidSigner(signer, context)` returns its selector only when `signer == current owner` and `context == abi.encode(current ownershipEpoch)`. Empty or stale context returns zero. This deliberate context rule prevents an old signer session from appearing current after a transfer away and back. Contract owners are identified by their contract address here; they authorize signatures via ERC-1271 and can call `execute` themselves.

## Signature format

The domain is EIP-712 `EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)` with name `PST Place Account`, version `1`, live chain ID, and this account address. The account exposes `domainSeparator()`, `executionDigest(...)`, and `validationDigest(hash)` for clients. Sign the returned 32-byte digest directly; do not add an `eth_sign` prefix.

| Use | EIP-712 primary type and fields |
| --- | --- |
| Signed CALL | `Execution(uint256 tokenChainId,address tokenContract,uint256 tokenId,uint256 ownershipEpoch,uint256 nonce,address to,uint256 value,bytes32 dataHash,uint8 operation,uint256 deadline)`; `dataHash = keccak256(data)`, `operation = 0`, `nonce = account.nonce()`. Submit through `executeWithSignature(to,value,data,deadline,signature)`. |
| ERC-1271 | `Validation(uint256 tokenChainId,address tokenContract,uint256 tokenId,uint256 ownershipEpoch,bytes32 hash)`; pass the original `hash` and signature to `isValidSignature(hash,signature)`. |

For an EOA owner, `signature` is 65 bytes `r || s || v` with `v` 27 or 28 and low `s`. For a contract owner, the account calls that owner's ERC-1271 `isValidSignature(digest,signature)` with a 50,000 gas cap. This also permits nested account owners: the inner owner's signature validates the outer account's typed digest. An invalid or unavailable owner returns ERC-1271 failure `0xffffffff`; a stale or expired signed CALL reverts. The execution nonce prevents state-change replay, and the ownership epoch prevents replay after transfer away and back. Any contract owner that needs more than 50,000 gas for ERC-1271 cannot authorize by signature through this module, though it may call `execute` directly.

## Events

`AccountActivated(uint256 indexed tokenId, address indexed account, address indexed claimant, uint256 tokenChainId, address collection, uint256 accountChainId, address creator, address implementation, bytes32 salt, bytes32 provenance, uint256 ownershipEpoch)` emits after the concrete account exists and before the ERC-721 receiver callback. The event and `binding()` carry the full binding descriptor. The account emits `FundsReceived(address indexed sender,uint256 amount)` for native ETH sent to `receive()`, and `CallExecuted(address indexed target,uint256 value,bytes32 indexed dataHash,uint256 indexed nonce,uint256 ownershipEpoch,bool bySignature,bytes32 returnHash)` after a successful CALL. Reverted calls leave no nonce or event change. The collection's own transfer and claim events remain the source of seat history.

## Cycle checks and limits

`_checkRecipient` rejects the account's own predicted address even before creation. For active local accounts it walks `ownerOf` and verifies `claimantOf` and `ownershipEpoch`; for a foreign deployed ERC-6551-style account it reads `token()` and that collection's `ownerOf`. It rejects direct, nested, and cross-collection cycles, unavailable local control, foreign-chain bindings, and chains deeper than 32 account hops. `_activateAccount` repeats the check after claim effects to catch a cycle that became visible at activation. A recipient with no deployed code cannot be identified as someone else's predicted account; if that later becomes a local account, activation checks its then-current owner chain. Unrecognized or nonstandard foreign account contracts cannot be proven safe by this interface. The collection must keep `_checkRecipient` on every ownership-changing path; this mixin cannot intercept an ERC-721 implementation that bypasses it.

## Offline measurements and checks

Run `forge test --match-path 'test/accounts/*' --use 0.8.26` from the repository root. No RPC, dependency install, or configuration edit is needed. The eleven tests exercise deterministic CREATE2 creation, binding and provenance, EOA and ERC-1271 owners, wrong account/token/chain domains, stale contexts, transfer away and back, signed and direct execution, replay/expiry/failure, ETH receipt and payment, disabled control, callback order, factory authorization, and direct/nested/cross-collection cycles.

Unoptimized solc 0.8.26 measurements from `forge inspect <Contract> deployedBytecode` and the Foundry gas report:

| Contract | Runtime bytes | Creation bytes (without constructor args) | Observed gas |
| --- | ---: | ---: | ---: |
| `PlaceAccount` | 11,077 | 13,082 | `execute` 37,048–51,953; `executeWithSignature` 31,053–112,797 including reverting paths. |
| `PlaceAccountFactory` | 15,123 | 15,535 | `accountOf` 12,473. |
| Test `PlaceCollectionHarness` | 8,634 | 24,520 | Claim paths up to 2,475,717 in the report; transfer paths up to 88,732. |

These are local measurements, not a launch gas budget or a production collection size. The harness's creation bytecode includes the factory's creation bytecode. Each deployed runtime remains below the 24,576-byte EVM limit. A real collection must remeasure size and gas after ERC-721, claim, and metadata integration. No Sepolia or mainnet deployment was made for this item.
