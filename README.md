# Personal Superposition Token: release runbook

An ERC-721 "place" collection: 3,000 places minted to the collection at deployment, claimed by Merkle proof, with a 2%
ERC-2981 royalty to the treasury and no transfer fee.

| Network | Status |
|---|---|
| Sepolia (11155111) | **Pending.** Not deployed; there is no receipt, address or transaction to cite yet. |
| Ethereum (1) | **Not started.** Needs its own allowlist, reviews and operator approval, listed below. |

Sepolia values, for the test release only:

- Treasury and sole allowlist member: `0x4e0fA57Bde726079356537E2F34d671E9F41ADbc`
- Root: `0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8`, proof `[]`

| Path | Contents |
|---|---|
| `ops/` | Deployment verifier and site packager, [reference](ops/README.md) |
| `tools/tree/` | Allowlist tree generator; `sepolia.json` is its test output |
| `site/` | Claim site source |
| `out/Place.sol/Place.json` | Contract artifact, produced by `forge build` |

`tools/tree/`, `site/` and the contract are built separately from `ops/`. Confirm these paths once they are merged.

## Sepolia release

1. **Freeze.** Pick the commit. Run `forge build`, `forge test` and `node --test 'test/ops/*.test.mjs'` on a clean
   checkout, and keep `out/Place.sol/Place.json` from that build.
2. **Check the tree.** `tools/tree/sepolia.json` must hold the root above and one empty proof.
3. **Deploy.** The network's deployer does this. Nothing in `ops/` holds a key or sends a transaction.
4. **Collect from the deployer:**
   - transaction hash, Place address and the commit and compiler settings that were deployed;
   - constructor arguments, ABI-encoded;
   - for a factory deployment, also the factory address, the contract that ran CREATE or CREATE2, and the effective
     CREATE2 salt or the CREATE nonce, written as a [creation file](ops/README.md#inputs).
5. **Verify**, after 12 confirmations and while the endpoint still has the block's state:

   ```sh
   node ops/verify-deployment.mjs --rpc-url "$SEPOLIA_RPC_URL" --tx "$DEPLOY_TX" --contract "$PLACE" \
     --artifact out/Place.sol/Place.json --tree tools/tree/sepolia.json
   ```

   For a factory deployment add `--factory "$FACTORY" --creation creation.json`.
6. **Package.** Repeat the command with `--site site --out release/sepolia`. If `site/` has a build step, pass its build
   output instead.
7. **Cross-check.** Repeat with another provider and `--out release/sepolia-check`, then
   `diff -r release/sepolia release/sepolia-check` must print nothing.
8. **Review and publish.** Open the explorer links in `evidence/evidence.json`, try the packaged site, then publish
   `release/sepolia/site`. Only now change the Sepolia status above, citing the receipt.

If any check fails, nothing is written. Do not edit the evidence or the site files by hand; find the cause and run again.

## Mainnet checklist (chain 1)

The Sepolia allowlist is a test list with one member. Its root, tree file and packaged site must never be used on
mainnet or offered as a default. The verifier has no mainnet mode, so a Sepolia configuration cannot pass there by
accident; adding one is a step below.

**Allowlist**
- [ ] Get the real list from its owner, with a named approver and a fixed cut-off.
- [ ] Generate a new tree from it into a new file. Do not edit `sepolia.json`.
- [ ] Have a second person regenerate the root independently from the same list and get the same value.
- [ ] Review the entry count, duplicates, the zero address and contract accounts that cannot claim.
- [ ] Confirm that the new root differs from the Sepolia root, and record its approval.

**Treasury and art**
- [ ] Confirm the mainnet treasury with its owner over a second channel. Do not carry over the Sepolia value unasked.
- [ ] Confirm that the treasury can receive royalties and that its signers have access.
- [ ] Check the art and metadata for ids 1 to 3000 against their published SHA-256 receipts.
- [ ] Confirm that metadata is final, or that its owner accepts how it can change.

**Contract**
- [ ] Get an independent audit of the exact commit; resolve or accept every finding in writing.
- [ ] Rebuild from a clean checkout and compare the artifact with the audited one.
- [ ] Review gas for deployment and claims, the contract size and the fee limit at current prices.
- [ ] Rehearse the final commit, constructor shape and deployment route on Sepolia, through step 8 above.

**Verifier**
- [ ] Add a reviewed mainnet profile beside `SEPOLIA` in `ops/lib/verify.mjs`: chain 1, its genesis hash and explorer,
      the approved treasury, root and proofs, and a check that refuses the Sepolia root.
- [ ] Select that profile in `ops/verify-deployment.mjs` with an explicit option that has no mainnet default.
- [ ] Extend the tests, including a refusal of the Sepolia tree on chain 1.

**Approval and release**
- [ ] The operator approves in writing: commit, artifact hash, constructor arguments, root, treasury, deployment route
      and fee limit.
- [ ] The operator deploys. No key enters this repository or these tools.
- [ ] Verify with the mainnet profile through two unrelated providers, at a finalized block.
- [ ] Verify the source on the explorer.
- [ ] Package the site again from the mainnet tree and deployment. Never copy the Sepolia `site/` output.
- [ ] Check that the packaged site names chain 1 and the mainnet contract, then test one claim before announcing.
