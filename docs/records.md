# Public seat records v1

Inherit `PlaceRecords` in the collection. No constructor, helper deployment, hook or registration is needed. Calls to `IRecordSeat(address(this))` read `ownerOf(uint256) → address`, `claimantOf(uint256) → address` and `ownershipEpoch(uint256) → uint256`. The host must maintain a nonzero claimant after claim and advance the epoch on every ownership change, including a burn if supported. The collection remains responsible for transfer restrictions and cycle prevention.

These permanent public assertions describe the seat only. Never publish personal identity, secrets or private endpoints. Display **Owner-asserted seat DID**. DID control, DNS, PDS availability and personal identity are unverified. Neither signer records nor wallet bindings confer any permissions over the NFT, primary account or services.

## ABI

All IDs, epochs, chains, revisions and expiry values are uint256. Mutations are nonpayable, return nothing and require the current owner of a claimed seat with positive epoch. Approval and prior ownership give no write access.

- `currentRecord(uint256 id) view returns (uint8 version,uint256 epoch,uint256 revision,bytes32 recordHash,string ownerAssertedDID,bool available)` returns version 1 and the host's current epoch. Revision and hash always describe the last append, initially both zero. A missing, disabled, foreign-chain or stale record returns empty DID and false. Availability refers only to the local association.
- `updateRecord(uint256 id,uint8 action,bytes data)` accepts the first five actions below. Data is raw bytes without an inner ABI length or string wrapper.
- `walletDigest(uint256 id,Wallet w,uint256 expiry) view returns (bytes32)` computes the next consent digest without checking eligibility.
- `bindWallet(uint256 id,Wallet w,uint256 expiry,bytes signature)` appends action 5 only on an available seat.
- Errors are `RecordOwnerRequired()`, `InvalidRecord()` and `InvalidWalletConsent()`. Host errors, validator reverts and ABI decoding failures can propagate.

| Code | Action | Event data and meaning |
| --- | --- | --- |
| 0 | AssertDID | ASCII seat DID, initializes history or changes an available DID |
| 1 | RotateSigner | Nonzero 32-byte digest of public signer descriptor |
| 2 | RelocatePDS | Nonzero 32-byte digest of public PDS descriptor |
| 3 | Disable | Empty bytes, ends all active associations |
| 4 | Recover | ASCII seat DID, starts fresh associations after any previous record, including while live |
| 5 | BindWallet | `abi.encode(w, expiry)` including replacement reference |

Use lowercase `did:plc:` with exactly 24 characters from a–z and 2–7, or lowercase domain-only `did:web:` with at least two ASCII DNS labels, each 1–63 alphanumeric or hyphen characters without leading or trailing hyphens. Final label starts with a letter. Total DID length is capped at 253 bytes. Ports, paths and escapes are excluded. For interoperable descriptor commitments use SHA-256 of the exact public descriptor bytes. The contract treats digests as opaque.

## Consent

`Wallet` is the static tuple in this order.

```solidity
(uint256 accountChain,address account,address registry,address implementation,
 bytes32 salt,bytes32 provenance,uint256 replaces)
```

Account chain, account and provenance must be nonzero. Preserve the actual deployment fields, using zero for inapplicable registry, implementation or salt. Provenance is a public origin commitment. Use the account's own provenance value when available. Deployment facts are asserted by the parties and require independent verification.

The EIP-712 domain has name PlaceRecords, version 1 (string), current chainId and collection verifyingContract. Exact type strings follow.

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
BindWallet(uint256 id,uint256 epoch,uint256 revision,bytes32 previous,bytes32 descriptor,uint256 expiry)
```

Use current epoch, next revision, last record hash and `descriptor = keccak256(abi.encode(w))`. Expiry is inclusive Unix seconds. Any append changes the challenge. Sign the typed digest directly with a 65-byte low-s EOA signature (r,s,v with v 27 or 28). For accounts with local code the account chain must be local and ERC-1271 isValidSignature must return 0x1626ba7e. For PlaceAccount the owner signs `account.validationDigest(collection.walletDigest(id,w,expiry))`. A remote chain descriptor can establish ECDSA key consent for an address without local code only. It cannot attest remote code, state or contract authority.

## Event replay

```solidity
event SeatRecord(uint256 indexed id, uint256 indexed epoch, uint256 indexed revision,
    uint256 chain, address collection, address owner, bytes32 previous,
    bytes32 recordHash, uint8 action, bytes data);
```

Filter by collection emitter. For each token follow consecutive revisions from 1, verify previous starts at zero and matches the preceding hash, and recompute
`keccak256(abi.encode(chain,collection,id,epoch,revision,previous,owner,action,data))`.
Token coordinates are in the envelope. Wallet consent signatures are transaction inputs. Archive logs for history. Storage exposes only the head.

Observe host transfers and recheck currentRecord even without a new SeatRecord. A transfer back never restores links. Following transfer with prior history, use Recover. For a seat with no history use AssertDID. Reset all signer, PDS and wallet links on disable, epoch change or recovery. Otherwise update only the indicated field. Wallets coexist by (accountChain, account). Zero replaces adds a wallet. A positive value retires exactly that active wallet revision in the current association set. Updating an already active account must reference its own revision. Recovery requires fresh wallet consents. No transition erases prior events.
