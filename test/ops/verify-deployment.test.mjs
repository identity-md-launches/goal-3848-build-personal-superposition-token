import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeCall, topicAddress, topicUint, wordAddress, wordUint } from '../../ops/lib/evm.mjs';
import { keccakHex, keccakText } from '../../ops/lib/keccak.mjs';
import { READ_METHODS } from '../../ops/lib/rpc.mjs';
import { SEPOLIA } from '../../ops/lib/verify.mjs';
import { main } from '../../ops/verify-deployment.mjs';
import { DEPLOYER, FACTORY, STRANGER, TREASURY, artifact, chain, goodCode, hash, tree, workspace } from './fixture.mjs';

const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

/** Run the real command function on a synthetic chain. Every run must leave the site source untouched. */
async function run(c, options = {}, mutateArgs = (a) => a) {
  const w = workspace(c, options);
  const argv = mutateArgs(w.argv, w);
  const messages = [];
  const say = (m) => messages.push(m);
  const code = await main(argv, { makeRpc: () => c.rpc, log: say, warn: say });
  assert.equal(readFileSync(join(w.site, 'deployment.json'), 'utf8'), '{"placeholder":true}');
  assert.equal(existsSync(join(w.site, 'proofs.json')), false);
  return { ...w, code, text: messages.join('\n') };
}

async function refuses(c, failedCheck, options, mutateArgs) {
  const r = await run(c, options, mutateArgs);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, failedCheck);
  assert.equal(existsSync(join(r.dir, 'release')), false, 'a failed check must leave no output');
  rmSync(r.dir, { recursive: true });
}

for (const mode of ['direct', 'create2', 'create']) {
  test(`${mode}: a consistent deployment is verified and packaged`, async () => {
    const c = chain(mode);
    const r = await run(c);
    assert.equal(r.code, 0, r.text);
    const deployment = {
      chainId: 11155111, contract: c.contract, transactionHash: c.tx.hash, blockNumber: 100, root: SEPOLIA.root,
      codeHash: keccakHex(goodCode),
    };
    assert.deepEqual(readJson(r.out, 'site/deployment.json'), deployment);
    assert.deepEqual(readJson(r.out, 'site/proofs.json'), { root: SEPOLIA.root, proofs: { [TREASURY.toLowerCase()]: [] } });
    assert.deepEqual(readJson(r.out, 'evidence/receipt.json'), c.receipt);
    const evidence = readJson(r.out, 'evidence/evidence.json');
    for (const [key, value] of Object.entries(deployment)) assert.equal(evidence[key], value);
    assert.equal(evidence.blockHash, c.block.hash);
    assert.ok(evidence.checks.length > 40 && evidence.checks.every((x) => x.ok));
    assert.equal(evidence.creation.mode, mode === 'direct' ? 'direct' : 'factory');
    assert.equal(evidence.creation.initCodeVerified, mode !== 'create');
    assert.deepEqual(evidence.immutables.map((i) => i.value), [SEPOLIA.root, topicAddress(TREASURY)]);
    assert.equal(evidence.explorer.transaction, `https://sepolia.etherscan.io/tx/${c.tx.hash}`);
    assert.deepEqual(Object.keys(evidence.siteSha256), ['assets/app.js', 'deployment.json', 'index.html', 'proofs.json']);
    const index = readFileSync(join(r.out, 'site/index.html'));
    assert.equal(evidence.siteSha256['index.html'], createHash('sha256').update(index).digest('hex'));
    assert.deepEqual(readdirSync(join(r.dir, 'release')), ['sepolia'], 'no staging directory is left');
    assert.ok(c.seen.every(([method]) => READ_METHODS.has(method)));
    rmSync(r.dir, { recursive: true });
  });
}

test('without --site and --out it verifies and writes nothing', async () => {
  const r = await run(chain(), {}, (a) => a.slice(0, a.indexOf('--site')));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /Nothing written/);
  assert.equal(existsSync(join(r.dir, 'release')), false);
});

const OWNER = 'ownerOf(uint256)';
const returns = (signature, value, ...args) => (c) => {
  c.calls[encodeCall(signature, ...args)] = typeof value === 'function' ? value(c) : value;
};
const log = (edit) => (c) => edit(c.receipt.logs[0]);
const royalty = (to, amount) => (c) => {
  c.royalty = (id, price) => `0x${wordAddress(to)}${wordUint(amount(price))}`;
};
const twoPercent = (price) => (price * 2n) / 100n;

// What is wrong, how the collection was created, the change to the chain, the check that must fail.
const REFUSALS = [
  ['wrong chain id', 'direct', (c) => { c.chainId = '0x1'; }, /FAIL chain\.id/],
  ['a chain that only copies the id', 'direct', (c) => { c.genesis = { hash: hash('devnet') }; }, /FAIL chain\.genesis/],
  ['a pending transaction', 'direct', (c) => { c.receipt = null; }, /FAIL transaction\.mined/],
  ['an unknown transaction', 'direct', (c) => { c.tx = null; }, /FAIL transaction\.mined/],
  ['a reverted transaction', 'direct', (c) => { c.receipt.status = '0x0'; }, /FAIL receipt\.status/],
  ['a receipt of another transaction', 'direct', (c) => { c.receipt.transactionHash = hash('x'); }, /FAIL receipt\.transactionHash/],
  ['transaction and receipt in different blocks', 'direct', (c) => { c.tx.blockHash = hash('x'); }, /FAIL transaction\.blockHash/],
  ['a block without the transaction', 'direct', (c) => { c.block.transactions = []; }, /FAIL block\.contains-transaction/],
  ['a reorged block', 'direct', (c) => { c.canonicalHashes = [hash('fork')]; }, /FAIL block\.canonical/],
  ['a reorg during verification', 'direct', (c) => { c.canonicalHashes.push(hash('fork')); }, /FAIL block\.still-canonical/],
  ['too few confirmations', 'direct', (c) => { c.head = c.block.number; }, /FAIL block\.confirmations: expected at least 12, got 1/],

  ['a receipt naming another contract', 'direct', (c) => { c.receipt.contractAddress = STRANGER; }, /FAIL creation\.receipt-address/],
  ['a nonce that does not make the address', 'direct', (c) => { c.tx.nonce = '0x9'; }, /FAIL creation\.derived-address/],
  ['creation code from another build', 'direct', (c) => { c.tx.input = `0xff${c.tx.input.slice(4)}`; }, /FAIL creation\.initcode/],
  ['missing constructor arguments', 'direct', (c) => { c.tx.input = c.tx.input.slice(0, -64); }, /FAIL creation\.constructor-args/],
  ['a collection that already existed', 'direct', (c) => { c.parentCode[c.contract] = goodCode; }, /FAIL creation\.no-code-before/],
  ['a factory transaction without factory inputs', 'create2', (c) => { c.creation = undefined; }, /FAIL creation\.mode/],
  ['factory inputs for a direct creation', 'direct', (c) => {
    c.factory = FACTORY;
    c.creation = { method: 'create', creator: FACTORY, nonce: 5 };
  }, /FAIL creation\.mode/],
  ['a transaction to another factory', 'create2', (c) => { c.tx.to = c.receipt.to = STRANGER; }, /FAIL creation\.factory/],
  ['a creator that is not the factory', 'create2', (c) => { c.creation.creator = STRANGER; }, /FAIL creation\.issuer/],
  ['another CREATE2 salt', 'create2', (c) => { c.creation.salt = topicUint(8); }, /FAIL creation\.derived-address/],
  ['other CREATE2 constructor arguments', 'create2', (c) => { c.creation.constructorArgs = `0x${'00'.repeat(64)}`; }, /FAIL creation\.derived-address/],
  ['a factory without code', 'create2', (c) => { delete c.code[FACTORY]; }, /FAIL creation\.factory-is-contract/],
  ['another factory nonce', 'create', (c) => { c.creation.nonce = 6; }, /FAIL creation\.derived-address/],
  ['a factory nonce spent in an earlier block', 'create', (c) => { c.nonces[c.block.parentHash] = '0x6'; }, /FAIL creation\.nonce-used-in-block/],

  ['the deployment event from another emitter', 'direct', log((l) => { l.address = STRANGER; }), /FAIL event\.consecutive-transfer-count/],
  ['the event emitted by the factory', 'create2', log((l) => { l.address = FACTORY; }), /FAIL event\.consecutive-transfer-count/],
  ['a second batch event', 'direct', (c) => { c.receipt.logs.push(c.receipt.logs[0]); }, /FAIL event\.consecutive-transfer-count/],
  ['a batch that starts at 0', 'direct', log((l) => { l.topics[1] = topicUint(0); }), /FAIL event\.consecutive-transfer:/],
  ['a batch that ends at 2999', 'direct', log((l) => { l.data = topicUint(2999); }), /FAIL event\.consecutive-transfer:/],
  ['a batch from a non-zero address', 'direct', log((l) => { l.topics[2] = topicAddress(STRANGER); }), /FAIL event\.consecutive-transfer:/],
  ['a batch sent to another account', 'direct', log((l) => { l.topics[3] = topicAddress(STRANGER); }), /FAIL event\.consecutive-transfer:/],
  ['a transfer out in the deployment', 'direct', (c) => {
    c.receipt.logs.push({ ...c.receipt.logs[0], topics: [keccakText('Transfer(address,address,uint256)')] });
  }, /FAIL event\.no-other-transfer/],
  ['a log from another transaction', 'direct', log((l) => { l.transactionHash = hash('x'); }), /FAIL event\.logs-belong-to-receipt/],

  ['no code', 'direct', (c) => { delete c.code[c.contract]; }, /FAIL code\.present/],
  ['one changed code byte', 'direct', (c) => { c.code[c.contract] = `${goodCode.slice(0, -2)}01`; }, /FAIL code\.matches-build/],
  ['longer code', 'direct', (c) => { c.code[c.contract] = `${goodCode}00`; }, /FAIL code\.matches-build: .*length differs/],
  ['one immutable with two values', 'direct', (c) => {
    c.code[c.contract] = goodCode.replace(SEPOLIA.root.slice(2), 'ab'.repeat(32));
  }, /FAIL code\.matches-build: .*two values/],

  ['the wrong supply', 'direct', returns('totalSupply()', topicUint(2999)), /FAIL state\.total-supply/],
  ['a missing function', 'direct', returns('totalSupply()', '0x'), /FAIL state\.total-supply: .*got error/],
  ['an incomplete inventory', 'direct', (c) => returns('balanceOf(address)', topicUint(2999), wordAddress(c.contract))(c), /FAIL state\.inventory/],
  ['token 1 held elsewhere', 'direct', returns(OWNER, topicAddress(STRANGER), wordUint(1)), /FAIL state\.owner-of-1:/],
  ['token 3000 held elsewhere', 'direct', returns(OWNER, topicAddress(STRANGER), wordUint(3000)), /FAIL state\.owner-of-3000:/],
  ['a token 0', 'direct', returns(OWNER, (c) => topicAddress(c.contract), wordUint(0)), /FAIL state\.owner-of-0-reverts/],
  ['a token 3001', 'direct', returns(OWNER, (c) => topicAddress(c.contract), wordUint(3001)), /FAIL state\.owner-of-3001-reverts/],
  ['an RPC failure where a revert was expected', 'direct', (c) => {
    c.failing.add(encodeCall(OWNER, wordUint(0)));
  }, /FAIL state\.owner-of-0-reverts: .*missing trie node/],
  ['another on-chain root', 'direct', returns('merkleRoot()', hash('root')), /FAIL state\.merkle-root/],
  ['a refused member proof', 'direct', (c) => { c.isAllowed = () => topicUint(0); }, /FAIL state\.allowed-0x4e0f/],
  ['a contract that accepts any proof', 'direct', (c) => { c.isAllowed = () => topicUint(1); }, /FAIL state\.bogus-proof-refused[^]*FAIL state\.outsider-refused/],
  ['a royalty to another receiver', 'direct', royalty(STRANGER, twoPercent), /FAIL state\.royalty-1-at-0/],
  ['a 2.5% royalty', 'direct', royalty(TREASURY, (p) => (p * 25n) / 1000n), /FAIL state\.royalty-3000-at-10000/],
  ['a royalty that rounds up', 'direct', royalty(TREASURY, (p) => (p * 2n + 99n) / 100n), /FAIL state\.royalty-1-at-49/],
];
for (const [name, mode, edit, check] of REFUSALS) {
  test(`refuses ${name}, with no output`, () => refuses(chain(mode, edit), check));
}

test('--deployer and --creator are enforced when given', async () => {
  await refuses(chain(), /FAIL creation\.deployer/, { extra: ['--deployer', STRANGER] });
  await refuses(chain('create2'), /FAIL creation\.issuer/, { extra: ['--creator', STRANGER] });
  const r = await run(chain('create2'), { extra: ['--creator', FACTORY, '--deployer', DEPLOYER] });
  assert.equal(r.code, 0, r.text);
});

test('a valid tree for any other allowlist is not the Sepolia tree', async () => {
  await refuses(chain(), /FAIL tree\.root/, { treeJson: { root: keccakHex(STRANGER), proofs: { [STRANGER]: [] } } });
});

const editArtifact = (edit) => {
  const a = artifact();
  edit(a);
  return { artifactJson: a };
};
const swap = (flag, value) => (a) => a.map((x, i) => (a[i - 1] === flag ? value : x));
const drop = (flag) => (a) => a.filter((x, i) => x !== flag && a[i - 1] !== flag);
const BAD_INPUT = [
  [/--tx is required/, {}, drop('--tx')],
  [/--artifact is required/, {}, drop('--artifact')],
  [/--tree is required/, {}, drop('--tree')],
  [/--contract is required/, {}, drop('--contract')],
  [/--rpc-url is required/, {}, drop('--rpc-url')],
  [/--rpc-url must be https/, {}, swap('--rpc-url', 'http://rpc.fixture.invalid')],
  [/--tx must be/, {}, swap('--tx', '0x12')],
  [/--contract must be/, {}, swap('--contract', '0x12')],
  [/--site and --out go together/, {}, drop('--out')],
  [/--confirmations must be/, { extra: ['--confirmations', '0'] }],
  [/--factory and --creation go together/, { extra: ['--factory', FACTORY] }],
  [/Unknown option/, { extra: ['--private-key', 'x'] }],
  [/artifact: file not found/, {}, swap('--artifact', '/nonexistent.json')],
  [/tree: not readable JSON/, { treeJson: '{' }],
  [/bytecode.object is missing or empty/, editArtifact((a) => { a.bytecode.object = '0x'; })],
  [/not linked 0x hex/, editArtifact((a) => { a.bytecode.object = `0x60__$${'a'.repeat(34)}$__`; })],
  [/outside the runtime code/, editArtifact((a) => { a.deployedBytecode.immutableReferences[12][0].start = 90; })],
  [/not a zero placeholder/, editArtifact((a) => { a.deployedBytecode.immutableReferences[12][0].start = 0; })],
  [/does not lead to the root/, { treeJson: { ...tree(), proofs: { [TREASURY]: [hash('x')] } } }],
  [/appears twice/, { treeJson: { ...tree(), proofs: { [TREASURY]: [], [TREASURY.toLowerCase()]: [] } } }],
  [/no proofs/, { treeJson: { ...tree(), proofs: {} } }],
  [/proofs must be an object/, { treeJson: { root: SEPOLIA.root } }],
  [/chainId 1 is not 11155111/, { treeJson: { ...tree(), chainId: 1 } }],
  [/index\.html is missing/, {}, (a, w) => (rmSync(join(w.site, 'index.html')), a)],
  [/not a regular file/, {}, (a, w) => (symlinkSync('index.html', join(w.site, 'link')), a)],
  [/out: already exists/, {}, (a, w) => swap('--out', w.dir)(a)],
  [/outside the site directory/, {}, (a, w) => swap('--out', join(w.site, 'new', 'release'))(a)],
  [/method must be/, {}, undefined, { method: 'trace' }],
  [/salt is missing/, {}, undefined, { salt: undefined }],
  [/unknown field note/, {}, undefined, { note: 'x' }],
  [/salt must be bytes32/, {}, undefined, { salt: '0x07' }],
  [/creator must be an address/, {}, undefined, { creator: 'factory' }],
];
for (const [message, options, mutate, creation] of BAD_INPUT) {
  test(`bad input ${message} stops before any network read`, async () => {
    const c = chain(creation ? 'create2' : 'direct', (x) => Object.assign(x.creation ?? {}, creation));
    const r = await run(c, options, mutate);
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, message);
    assert.equal(c.seen.length, 0);
    assert.equal(existsSync(join(r.dir, 'release')), false);
    rmSync(r.dir, { recursive: true });
  });
}

test('a write failure leaves neither a release nor a staging directory', async () => {
  const c = chain();
  // The site changes between the first path check and the copy.
  const { rpc } = c;
  let site;
  c.rpc = (method, params) => {
    if (method === 'eth_blockNumber') rmSync(join(site, 'index.html'));
    return rpc(method, params);
  };
  const r = await run(c, {}, (a, w) => ((site = w.site), a));
  assert.notEqual(r.code, 0, r.text);
  assert.equal(existsSync(join(r.dir, 'release')), false);
  rmSync(r.dir, { recursive: true });
});

test('the command itself starts, prints usage and rejects missing input', () => {
  const cli = fileURLToPath(new URL('../../ops/verify-deployment.mjs', import.meta.url));
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage:/);
  const none = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /--rpc-url is required/);
});
