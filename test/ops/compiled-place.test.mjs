// The verifier against the compiled src/Place.sol, run by a private in-memory anvil. Nothing here reaches a network.
// The only thing faked is the genesis hash: anvil cannot have Sepolia's. Skipped, with a reason, when forge or anvil
// is not installed; PST_REQUIRE_COMPILED=1 turns the skip into a failure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { create2Address, createAddress, encodeCall, wordUint } from '../../ops/lib/evm.mjs';
import { keccakHex, keccakText } from '../../ops/lib/keccak.mjs';
import { parseArtifact, parseTree } from '../../ops/lib/inputs.mjs';
import { createRpc } from '../../ops/lib/rpc.mjs';
import { SEPOLIA, VerificationError, verifyDeployment } from '../../ops/lib/verify.mjs';
import { main } from '../../ops/verify-deployment.mjs';
import { TREASURY, metadata, sha256, tree, workspace } from './fixture.mjs';

const missing = ['forge', 'anvil'].filter((tool) => spawnSync(tool, ['--version']).status !== 0);
if (missing.length && process.env.PST_REQUIRE_COMPILED) throw new Error(`not installed: ${missing.join(', ')}`);
const options = { skip: missing.length ? `not installed: ${missing.join(', ')}` : false };

const ROOT = SEPOLIA.root.slice(2);
const SALT = wordUint(7);
const WRONG_ROOT = keccakText('another root').slice(2);
// Runtime: copy calldata to memory and CREATE it. The prefix returns those nine bytes.
const CREATE_FACTORY = '0x68365f5f37365f5ff0005f5260096017f3';
// Runtime: the same with CREATE2; the first calldata word is the salt.
const CREATE2_FACTORY = '0x716020360360205f375f35602036035f5ff5005f526012600ef3';

let dir;
let json;
let artifact;
let node;
let url;
let sender;
let factories;

async function send(method, params = []) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const reply = await res.json();
  if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result;
}
const transact = (tx) => send('eth_sendTransaction', [{ from: sender, gas: '0x7a1200', ...tx }]);
/** anvil answers a transaction before it has mined it. */
async function receiptOf(hash) {
  for (let i = 0; i < 500; i++) {
    const receipt = await send('eth_getTransactionReceipt', [hash]);
    if (receipt) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('anvil did not mine the transaction');
}
const mine = (n) => send('anvil_mine', [`0x${n.toString(16)}`]);

/** The production RPC client pointed at anvil, with Sepolia's genesis hash; `alter` may change a reply. */
function reader(alter = (method, params, value) => value) {
  const rpc = createRpc(url);
  return async (method, params) => {
    const value = await rpc(method, params);
    if (method === 'eth_getBlockByNumber' && params[0] === '0x0') return { ...value, hash: SEPOLIA.genesisHash };
    return alter(method, params, value);
  };
}

/** Create Place with `args` after its creation code, and return a verification request. */
async function deploy(mode, args = ROOT) {
  const init = artifact.creation + args;
  const request = { artifact, tree: parseTree(tree(), SEPOLIA.chainId) };
  if (mode === 'direct') {
    request.transactionHash = await transact({ data: init });
    request.contract = (await receiptOf(request.transactionHash)).contractAddress;
  } else {
    request.factory = factories[mode];
    const nonce = Number(await send('eth_getTransactionCount', [request.factory, 'latest']));
    request.transactionHash = await transact({ to: request.factory, data: (mode === 'create2' ? `0x${SALT}` : '0x') + init.slice(2) });
    if (mode === 'create2') {
      request.contract = create2Address(request.factory, `0x${SALT}`, init);
      request.creation = { method: 'create2', creator: request.factory, salt: `0x${SALT}`, constructorArgs: `0x${args}` };
    } else {
      request.contract = createAddress(request.factory, nonce);
      request.creation = { method: 'create', creator: request.factory, nonce };
    }
  }
  assert.equal((await receiptOf(request.transactionHash)).status, '0x1');
  assert.notEqual(await send('eth_getCode', [request.contract, 'latest']), '0x', 'the deployment itself must work');
  await mine(12);
  return request;
}

/** Names of the failed checks. */
async function failures(request, alter) {
  try {
    await verifyDeployment(reader(alter), request);
  } catch (error) {
    if (!(error instanceof VerificationError)) throw error;
    return error.checks.filter((c) => !c.ok).map((c) => c.name);
  }
  return [];
}

before(async () => {
  if (options.skip) return;
  dir = mkdtempSync(join(tmpdir(), 'pst-compiled-'));
  // Built here, not read from out/, so the test can never run on a stale artifact.
  const build = spawnSync(
    'forge', ['build', 'src/Place.sol', '--offline', '--out', join(dir, 'out'), '--cache-path', join(dir, 'cache')],
    { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' },
  );
  assert.equal(build.status, 0, build.stderr);
  json = JSON.parse(readFileSync(join(dir, 'out', 'Place.sol', 'Place.json'), 'utf8'));
  artifact = parseArtifact(json);

  // The EVM version of foundry.toml; a newer anvil default can price contract creation very differently.
  const args = ['--port', '0', '--chain-id', String(SEPOLIA.chainId), '--hardfork', 'cancun'];
  node = spawn('anvil', args, { stdio: ['ignore', 'pipe', 'inherit'] });
  url = await new Promise((resolve, reject) => {
    let output = '';
    node.on('error', reject);
    node.on('exit', (code) => reject(new Error(`anvil exited with ${code}`)));
    node.stdout.on('data', (chunk) => {
      output += chunk;
      const port = /Listening on 127\.0\.0\.1:(\d+)/.exec(output)?.[1];
      if (port) resolve(`http://127.0.0.1:${port}`);
    });
  });
  [sender] = await send('eth_accounts');
  factories = {};
  for (const [mode, data] of [['create', CREATE_FACTORY], ['create2', CREATE2_FACTORY]]) {
    factories[mode] = (await receiptOf(await transact({ data }))).contractAddress;
  }
});

after(() => {
  node?.removeAllListeners('exit');
  node?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the build has the constructor and the immutable the verifier expects', options, () => {
  assert.deepEqual(json.abi.find((e) => e.type === 'constructor').inputs.map((i) => `${i.type} ${i.name}`), ['bytes32 root_']);
  assert.ok(artifact.immutables.length >= 1);
});

for (const mode of ['direct', 'create2', 'create']) {
  test(`compiled Place, ${mode}: verified and packaged through the command function`, options, async () => {
    const request = await deploy(mode);
    const { contract, transactionHash, factory, creation } = request;
    const w = workspace({ contract, factory, creation, tx: { hash: transactionHash } }, { artifactJson: json });
    const messages = [];
    const say = (m) => messages.push(m);
    assert.equal(await main(w.argv, { makeRpc: () => reader(), log: say, warn: say }), 0, messages.join('\n'));

    const read = (path) => JSON.parse(readFileSync(join(w.out, path), 'utf8'));
    const mined = await receiptOf(transactionHash);
    assert.deepEqual(read('site/receipt.json'), mined);
    assert.deepEqual(read('evidence/receipt.json'), mined);
    assert.deepEqual(read('site/deployment.json'), {
      chainId: 11155111, contract, transactionHash, blockNumber: Number(mined.blockNumber), root: SEPOLIA.root,
      codeHash: keccakHex(await send('eth_getCode', [contract, 'latest'])),
    });
    const evidence = read('evidence/evidence.json');
    assert.equal(evidence.creation.initCodeVerified, mode !== 'create');
    assert.equal(evidence.immutables.find((i) => i.name === 'merkleRoot').value, SEPOLIA.root);
    // The contract's own JSON, byte for byte, as the synthetic fixture models it.
    for (const { id, sha256: digest } of evidence.contentReceipts) assert.equal(digest, sha256(metadata(contract, id)));
    rmSync(w.dir, { recursive: true });
  });
}

test('compiled Place: wrong and trailing constructor data', options, async () => {
  // Every one of these deploys and runs: only the exact comparison catches the trailing ones.
  assert.deepEqual(await failures(await deploy('direct', `${ROOT}00`)), ['creation.constructor-args']);
  assert.deepEqual(await failures(await deploy('direct', ROOT + wordUint(0))), ['creation.constructor-args']);
  assert.deepEqual(await failures(await deploy('create2', ROOT + wordUint(0))), ['creation.constructor-args']);
  const member = TREASURY.toLowerCase();
  const wrongRoot = ['code.immutables', 'state.merkle-root', `state.allowed-${member}`];
  assert.deepEqual(await failures(await deploy('direct', WRONG_ROOT)), ['creation.constructor-args', ...wrongRoot]);
  assert.deepEqual(await failures(await deploy('create2', WRONG_ROOT)), ['creation.constructor-args', ...wrongRoot]);
  assert.deepEqual(await failures(await deploy('create', WRONG_ROOT)), wrongRoot);
});

test('compiled Place, create: a trailing tail is invisible, which is why initCodeVerified is false', options, async () => {
  const { evidence } = await verifyDeployment(reader(), await deploy('create', ROOT + wordUint(0)));
  assert.equal(evidence.creation.initCodeVerified, false);
  assert.equal('initCodeHash' in evidence.creation, false);
});

test('compiled Place: one changed hex digit in a receipt or in metadata', options, async () => {
  const request = await deploy('direct');
  const change = (signature, at) => (method, params, value) =>
    method === 'eth_call' && params[0].data === encodeCall(signature, wordUint(3000))
      ? value.slice(0, at) + (value[at] === '1' ? '0' : '1') + value.slice(at + 1)
      : value;
  assert.deepEqual(await failures(request, change('receiptOf(uint256)', 65)), ['state.content-receipt-3000']);
  // Position 200 is inside the base64 text, near the start of the JSON.
  assert.ok((await failures(request, change('tokenURI(uint256)', 200))).includes('state.metadata-3000'));
});

const claim = () => ({
  from: TREASURY, data: encodeCall('claim(bytes32[])', wordUint(32), wordUint(0)), gasPrice: '0x77359400',
});
async function asTreasury(fn) {
  await send('anvil_setBalance', [TREASURY, '0xde0b6b3a7640000']);
  await send('anvil_impersonateAccount', [TREASURY]);
  await fn();
  await send('anvil_stopImpersonatingAccount', [TREASURY]);
}

test('compiled Place: a later claim does not change the result, one in the deployment block does', options, async () => {
  const request = await deploy('direct');
  const first = await verifyDeployment(reader(), request);
  await asTreasury(async () => receiptOf(await transact({ ...claim(), to: request.contract })));
  assert.equal(BigInt(await send('eth_call', [{ to: request.contract, data: encodeCall('nextId()') }, 'latest'])), 2n);
  assert.deepEqual(await verifyDeployment(reader(), request), first);

  const nonce = Number(await send('eth_getTransactionCount', [sender, 'latest']));
  const contract = createAddress(sender, nonce);
  await send('evm_setAutomine', [false]);
  let transactionHash;
  let claimHash;
  await asTreasury(async () => {
    transactionHash = await transact({ data: artifact.creation + ROOT, gasPrice: '0x174876e800' });
    claimHash = await transact({ ...claim(), to: contract });
    await mine(1);
  });
  await send('evm_setAutomine', [true]);
  await mine(12);
  const [made, claimed] = [await receiptOf(transactionHash), await receiptOf(claimHash)];
  assert.equal(made.blockHash, claimed.blockHash, 'both in one block');
  assert.equal(claimed.status, '0x1');
  const failed = await failures({ ...request, contract, transactionHash });
  for (const name of ['state.next-id', 'state.inventory', 'state.owner-of-1', 'state.metadata-1']) assert.ok(failed.includes(name), name);
});

test('compiled Place: the chain reorganizes away the deployment during verification', options, async () => {
  const request = await deploy('direct');
  let done = false;
  const failed = await failures(request, async (method, params, value) => {
    if (!done && method === 'eth_call' && params[0].data === encodeCall('tokenURI(uint256)', wordUint(1))) {
      done = true;
      await send('anvil_reorg', [13, []]);
    }
    return value;
  });
  assert.equal(done, true);
  assert.ok(failed.includes('block.still-canonical') && failed.includes('receipt.still-in-block'), failed.join());
});
