# P$T* Sepolia claim viewer

Serve this directory as static files over HTTPS (localhost for development). For example, from the repository root run `python3 -B -m http.server 8000 --bind 127.0.0.1 --directory site` and visit http://localhost:8000/ in a wallet browser. No build, CDN, external RPC setting or runtime dependency is required. Use a recent browser with ES modules, BigInt, Web Crypto and an EIP-6963 or injected EIP-1193 wallet.

## Integrate

Place both generated files beside index.html, from the same reviewed Sepolia release.

- deployment.json contains numeric chainId 11155111, contract (Place address), transactionHash (deployment), blockNumber (positive integer), root and codeHash (Ethereum Keccak-256 of the deployed runtime bytes). Use 0x-prefixed hex for addresses and hashes.
- proofs.json contains root and proofs, an object mapping lowercase addresses to arrays of bytes32 siblings. The test address 0x4e0fa57bde726079356537e2f34d671e9f41adbc maps to []. Both roots must equal 0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8.

The static origin and selected wallet provider are trust boundaries. Verify the deployment transaction, address and code hash independently before publishing these files. Missing handoffs disable claims. Refresh after adding them, or reload after replacing them. No example deployment ships.

The viewer reads merkleRoot(), nextId(), claimed(address), isAllowed(address,bytes32[]), ownerOf(uint256), tokenURI(uint256) and receiptOf(uint256) at one block number. It expects a nonzero claimed word after a claim and nextId 3001 on exhaustion. The UTF-8 metadata must have matching id, chainId, collection (contract address), $PLACE 1, name, tile, address, words and bound_key (null or original claimant address). Check these assumptions against the merged contract. The content receipt is SHA-256 over the base64-decoded bytes including any whitespace. Download and compare with `sha256sum place-1.json` for ID 1.

Use the wallet button to switch and authorize reads. Viewing an ID does not reserve it. Claim simulates claim(bytes32[]) and requests one zero-value transaction. The mined Claimed(address indexed account,uint256 indexed tokenId) selects the actual ID. Pending tracking lasts for the page session. Check wallet history after closing the page or replacing a transaction. Confirmation is a successful mined receipt, without a finality wait. Refresh for external transfers. No live mesh, artwork or price service is assumed.

## Offline checks

From the root with Node 22+, Playwright and its Chromium installed, run `node test/site/browser.mjs`. Optionally set IMD_PLAYWRIGHT to the Playwright index.mjs path and PLAYWRIGHT_BROWSERS_PATH to its browser directory. The test intercepts page requests locally and injects a mock provider. It needs no server, chain or credentials. With test/scratch present, append `--screens` to save screenshots there. Before launch repeat the flow in a mobile wallet against the actual handoff, including a post-transfer comparison of owner and bound_key.
