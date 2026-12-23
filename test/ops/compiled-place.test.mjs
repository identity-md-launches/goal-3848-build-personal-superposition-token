// Real creation code, logs, runtime and calls in Forge's offline EVM. The surrounding
// block, receipt envelope and transaction positions are synthetic. No RPC server needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeCall, topicUint, wordAddress, wordUint } from '../../ops/lib/evm.mjs';
import { keccakHex, keccakText } from '../../ops/lib/keccak.mjs';
import { parseArtifact } from '../../ops/lib/inputs.mjs';
import { RpcError } from '../../ops/lib/rpc.mjs';
import { SEPOLIA, VerificationError, verifyDeployment } from '../../ops/lib/verify.mjs';
import { main } from '../../ops/verify-deployment.mjs';
import { FOUNDER, TREASURY, chain, metadata, sha256, tree, workspace } from './fixture.mjs';

const missing = spawnSync('forge', ['--version']).status !== 0;
if (missing && process.env.PST_REQUIRE_COMPILED) throw new Error('forge is required');
const options = { skip: missing ? 'forge unavailable' : false };
const ROOT = SEPOLIA.root.slice(2);
const ARGS = ROOT + ROOT + wordAddress(FOUNDER);
const WRONG_ROOT = keccakText('another root').slice(2);
const scratch = fileURLToPath(new URL('../scratch/', import.meta.url));
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, 'pst-compiled-'));
const cwd = fileURLToPath(new URL('../..', import.meta.url));
let json;
let artifact;

function forge(...args) {
  const result = spawnSync('forge', [...args, '--offline', '--out', join(dir, 'out'), '--cache-path', join(dir, 'cache')],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr.slice(-1000));
  return result.stdout;
}

before(() => {
  if (missing) return;
  forge('build', 'test/ops/Probe.sol');
  json = JSON.parse(readFileSync(join(dir, 'out', 'Place.sol', 'Place.json'), 'utf8'));
  artifact = parseArtifact(json);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function deploy(mode, args = ARGS, claim = false) {
  const result = JSON.parse(forge('script', 'test/ops/Probe.sol:Probe', '--chain-id', '11155111', '--json',
    '--sig', 'run(bytes,bool,bool)', '0x' + args, String(mode === 'create2'), String(claim)));
  assert.equal(result.success, true);
  const frames = result.traces.at(-1)[1].arena.map(({ trace }) => trace);
  const made = frames.find((t) => t.kind === (mode === 'create2' ? 'CREATE2' : 'CREATE'));
  assert.ok(made?.success);
  assert.equal(made.data, artifact.creation + args);
  const { address: contract, caller: creator } = made;
  const calls = new Map(frames.filter((t) => t.address === contract && t.kind === 'STATICCALL').map((t) => [t.data, t]));
  const c = chain(mode);
  const { tx, receipt, block } = c;
  c.contract = contract;
  c.code[contract] = made.output;
  // Model the outer transaction separately from the script's creation frame.
  if (mode === 'direct') {
    tx.from = receipt.from = creator;
    tx.nonce = '0x1';
    tx.input = made.data;
    receipt.contractAddress = contract;
  } else {
    c.factory = tx.to = receipt.to = creator;
    c.code[creator] = result.traces[0][1].arena[0].trace.output;
    c.creation = mode === 'create2'
      ? { method: mode, creator, salt: topicUint(7), constructorArgs: '0x' + args }
      : { method: mode, creator, nonce: 1 };
    c.trace = { calls: [{ type: made.kind, from: creator, to: contract, input: made.data }] };
  }
  // A claim, when present, represents another transaction in the same block.
  receipt.logs = result.raw_logs.slice(0, claim ? 2 : undefined).map((log, i) => ({ ...receipt.logs[i], ...log }));
  const rpc = async (method, params) => {
    if (method === 'eth_getTransactionCount') {
      assert.equal(params[0], creator);
      return params[1].blockHash === block.parentHash ? '0x1' : '0x2';
    }
    if (method !== 'eth_call') return c.rpc(method, params);
    assert.deepEqual(params[1], { blockHash: block.hash, requireCanonical: true });
    assert.equal(params[0].to, contract);
    const frame = calls.get(params[0].data);
    assert.ok(frame, 'no compiled call for ' + params[0].data);
    if (!frame.success) throw new RpcError('execution reverted', { reverted: true });
    return frame.output;
  };
  const request = { contract, transactionHash: tx.hash, artifact, founder: FOUNDER, tree: tree(),
    creation: c.creation, factory: c.factory };
  return { c, request, rpc };
}

async function failures({ request, rpc }) {
  try {
    await verifyDeployment(rpc, request);
  } catch (error) {
    if (!(error instanceof VerificationError)) throw error;
    return error.checks.filter((c) => !c.ok).map((c) => c.name);
  }
  return [];
}

test('compiled constructor and immutable slots', options, () => {
  assert.deepEqual(json.abi.find((e) => e.type === 'constructor').inputs.map((i) => `${i.type} ${i.name}`),
    ['bytes32 individualsRoot_', 'bytes32 organisationsRoot_', 'address founder_']);
  assert.equal(artifact.immutables.length, 4);
});

for (const mode of ['direct', 'create2', 'create']) {
  test(`compiled Place, ${mode}: verified and packaged through the command function`, options, async (t) => {
    const { c, request, rpc } = deploy(mode);
    const { contract, transactionHash } = request;
    const groups = JSON.parse(readFileSync(join(cwd, 'tools/tree/sepolia-groups.json'), 'utf8'));
    const w = workspace(c, { artifactJson: json, treeJson: groups });
    t.after(() => rmSync(w.dir, { recursive: true }));
    const messages = [];
    const say = (m) => messages.push(m);
    assert.equal(await main(w.argv, { makeRpc: () => rpc, log: say, warn: say }), 0, messages.join('\n'));
    const read = (path) => JSON.parse(readFileSync(join(w.out, path), 'utf8'));
    assert.deepEqual(read('site/receipt.json'), c.receipt);
    assert.deepEqual(read('evidence/receipt.json'), c.receipt);
    assert.deepEqual(read('site/deployment.json'), {
      chainId: 11155111, contract, transactionHash, blockNumber: Number(c.receipt.blockNumber),
      individualsRoot: SEPOLIA.root, organisationsRoot: SEPOLIA.root, founder: FOUNDER, codeHash: keccakHex(c.code[contract]),
    });
    assert.deepEqual(read('site/proofs.json'), groups);
    const evidence = read('evidence/evidence.json');
    assert.equal(evidence.creation.initCodeVerified, true);
    assert.deepEqual(evidence.contentReceipts.map(({ id }) => id), [1, 60, 61, 1530, 1531, 3000]);
    for (const { id, sha256: digest } of evidence.contentReceipts) assert.equal(digest, sha256(metadata(contract, id)));
  });
}

test('compiled Place: wrong and trailing constructor data', options, async () => {
  assert.deepEqual(await failures(deploy('direct', ARGS + '00')), ['creation.constructor-args']);
  for (const mode of ['direct', 'create2', 'create']) {
    assert.deepEqual(await failures(deploy(mode, ARGS + wordUint(0))), ['creation.constructor-args']);
    const group = mode === 'direct' ? 'individuals' : 'organisations';
    const roots = group === 'individuals' ? WRONG_ROOT + ROOT : ROOT + WRONG_ROOT;
    assert.deepEqual(await failures(deploy(mode, roots + wordAddress(FOUNDER))), [
      'creation.constructor-args', 'code.immutables', `state.${group}-root`, `state.allowed-${group}-${TREASURY.toLowerCase()}`,
    ]);
  }
});

test('compiled Place: a changed receipt fails at every boundary', options, async () => {
  const probe = deploy('direct');
  const ids = [1, 60, 61, 1530, 1531, 3000];
  const changed = new Set(ids.map((id) => encodeCall('receiptOf(uint256)', wordUint(id))));
  const rpc = (method, params) => changed.has(params[0]?.data) ? topicUint(0) : probe.rpc(method, params);
  assert.deepEqual(await failures({ ...probe, rpc }), ids.map((id) => 'state.content-receipt-' + id));
});

test('compiled Place: an organisation claim in the deployment block fails verification', options, async () => {
  const failed = await failures(deploy('direct', ARGS, true));
  for (const name of ['state.organisations-next-id', 'state.inventory', 'state.owner-of-1531',
    'state.claimant-of-1531', 'state.metadata-1531']) assert.ok(failed.includes(name), name);
});
