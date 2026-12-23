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
import { writeRelease } from '../../ops/lib/package.mjs';
import { SEPOLIA, nameImmutables } from '../../ops/lib/verify.mjs';
import { main } from '../../ops/verify-deployment.mjs';
import {
  DEPLOYER, FACTORY, FOUNDER, STRANGER, TREASURY, abiText, artifact, chain, goodCode, hash, metadata, serveMetadata, sha256, tree, workspace,
} from './fixture.mjs';

const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

/** Run the real command function on a synthetic chain. Every run must leave the site source untouched. */
async function run(c, options = {}, mutateArgs = (a) => a) {
  const w = workspace(c, options);
  const argv = mutateArgs(w.argv, w);
  const messages = [];
  const say = (m) => messages.push(m);
  const code = await main(argv, { makeRpc: () => c.rpc, log: say, warn: say });
  for (const name of ['deployment.json', 'receipt.json']) {
    assert.equal(readFileSync(join(w.site, name), 'utf8'), '{"placeholder":true}');
  }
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
      chainId: 11155111, contract: c.contract, transactionHash: c.tx.hash, blockNumber: 100,
      individualsRoot: SEPOLIA.root, organisationsRoot: SEPOLIA.root, founder: FOUNDER,
      codeHash: keccakHex(goodCode),
    };
    assert.deepEqual(readJson(r.out, 'site/deployment.json'), deployment);
    assert.deepEqual(readJson(r.out, 'site/proofs.json'), tree());
    assert.deepEqual(readJson(r.out, 'evidence/receipt.json'), c.receipt);
    assert.deepEqual(readFileSync(join(r.out, 'site/receipt.json')), readFileSync(join(r.out, 'evidence/receipt.json')));
    const evidence = readJson(r.out, 'evidence/evidence.json');
    for (const [key, value] of Object.entries(deployment)) assert.equal(evidence[key], value);
    assert.equal(evidence.blockHash, c.block.hash);
    assert.ok(evidence.checks.length > 70 && evidence.checks.every((x) => x.ok));
    assert.equal(evidence.creation.mode, mode === 'direct' ? 'direct' : 'factory');
    assert.equal(evidence.creation.initCodeVerified, true);
    assert.deepEqual(evidence.immutables.map((i) => i.value), [SEPOLIA.root, SEPOLIA.root, topicAddress(FOUNDER), topicUint(SEPOLIA.chainId)]);
    assert.deepEqual(evidence.contentReceipts.map((x) => [x.id, x.sha256]), [1, 60, 61, 1530, 1531, 3000].map((id) => [id, sha256(metadata(c.contract, id))]));
    assert.equal(evidence.explorer.transaction, `https://sepolia.etherscan.io/tx/${c.tx.hash}`);
    assert.deepEqual(Object.keys(evidence.siteSha256), ['assets/app.js', 'deployment.json', 'index.html', 'proofs.json', 'receipt.json']);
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
  ['another constructor founder', 'direct', (c) => { c.tx.input = c.tx.input.slice(0, -64) + hash('root').slice(2); }, /FAIL creation\.constructor-args/],
  ['one trailing byte after the founder', 'direct', (c) => { c.tx.input += '00'; }, /FAIL creation\.constructor-args/],
  ['a trailing word after the founder', 'direct', (c) => { c.tx.input += wordAddress(TREASURY); }, /FAIL creation\.constructor-args/],
  ['a collection that already existed', 'direct', (c) => { c.parentCode[c.contract] = goodCode; }, /FAIL creation\.no-code-before/],
  ['a factory transaction without factory inputs', 'create2', (c) => { c.creation = undefined; }, /FAIL creation\.mode/],
  ['factory inputs for a direct creation', 'direct', (c) => {
    c.factory = FACTORY;
    c.creation = { method: 'create', creator: FACTORY, nonce: 5 };
  }, /FAIL creation\.mode/],
  ['a transaction to another factory', 'create2', (c) => { c.tx.to = c.receipt.to = STRANGER; }, /FAIL creation\.factory/],
  ['a creator that is not the factory', 'create2', (c) => { c.creation.creator = STRANGER; }, /FAIL creation\.issuer/],
  ['another CREATE2 salt', 'create2', (c) => { c.creation.salt = topicUint(8); }, /FAIL creation\.derived-address/],
  ['other CREATE2 constructor arguments', 'create2', (c) => { c.creation.constructorArgs = hash('root'); }, /FAIL creation\.constructor-args[^]*FAIL creation\.derived-address/],
  ['a trailing word in the CREATE2 arguments, even when the address follows from it', 'create2 trailing', () => {}, /^FAIL creation\.constructor-args[^\n]*\nNo release/],
  ['a factory without code', 'create2', (c) => { delete c.code[FACTORY]; }, /FAIL creation\.factory-is-contract/],
  ['missing CREATE frame', 'create', (c) => { c.trace = {}; }, /FAIL creation\.trace/],
  ['trailing CREATE data', 'create trailing', () => {}, /FAIL creation\.constructor-args/],
  ['another factory nonce', 'create', (c) => { c.creation.nonce = 6; }, /FAIL creation\.derived-address/],
  ['a factory nonce spent in an earlier block', 'create', (c) => { c.nonces[c.block.parentHash] = '0x6'; }, /FAIL creation\.nonce-used-in-block/],

  ['the deployment event from another emitter', 'direct', log((l) => { l.address = STRANGER; }), /FAIL event\.consecutive-transfer-count/],
  ['the event emitted by the factory', 'create2', log((l) => { l.address = FACTORY; }), /FAIL event\.consecutive-transfer-count/],
  ['a third batch event', 'direct', (c) => { c.receipt.logs.push(c.receipt.logs[0]); }, /FAIL event\.consecutive-transfer-count/],
  ['a batch that starts at 0', 'direct', log((l) => { l.topics[1] = topicUint(0); }), /FAIL event\.consecutive-transfer-1:/],
  ['a founder batch that ends at 2999', 'direct', log((l) => { l.data = topicUint(2999); }), /FAIL event\.consecutive-transfer-1:/],
  ['a batch from a non-zero address', 'direct', log((l) => { l.topics[2] = topicAddress(STRANGER); }), /FAIL event\.consecutive-transfer-1:/],
  ['a batch sent to another account', 'direct', log((l) => { l.topics[3] = topicAddress(STRANGER); }), /FAIL event\.consecutive-transfer-1:/],
  ['the second batch starts at 60', 'direct', (c) => { c.receipt.logs[1].topics[1] = topicUint(60); }, /FAIL event\.consecutive-transfer-61/],
  ['a claim event', 'direct', (c) => {
    c.receipt.logs.push({ ...c.receipt.logs[0], topics: [keccakText('Claimed(address,uint256)')] });
  }, /FAIL event\.no-claim/],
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

  ['an immutable that is not the root', 'create', (c) => {
    c.code[c.contract] = goodCode.replaceAll(SEPOLIA.root.slice(2), 'ab'.repeat(32));
  }, /FAIL code\.immutables/],

  ['another name', 'direct', returns('name()', abiText('Place')), /FAIL state\.name/],
  ['another symbol', 'direct', returns('symbol()', abiText('PST')), /FAIL state\.symbol/],
  ['a badly padded string', 'direct', returns('name()', `${abiText('place').slice(0, -2)}01`), /FAIL state\.name: .*padding/],
  ['another treasury', 'direct', returns('treasury()', topicAddress(STRANGER)), /FAIL state\.treasury/],
  ['a next id after a claim', 'direct', returns('nextIndividualId()', topicUint(62)), /FAIL state\.individuals-next-id/],
  ['a member who already claimed', 'direct', returns('claimedIndividual(address)', topicUint(1), wordAddress(TREASURY)), /FAIL state\.unclaimed-individuals-0x4e0f/],
  ['an incorrect founder', 'direct', returns('founder()', topicAddress(TREASURY)), /FAIL state\.founder/],
  ['an incorrect founder balance', 'direct', returns('balanceOf(address)', topicUint(61), wordAddress(FOUNDER)), /FAIL state\.founder-balance/],
  ['a later organisation counter', 'direct', returns('nextOrganisationId()', topicUint(1532)), /FAIL state\.organisations-next-id/],
  ['a claimed organisation', 'direct', returns('claimedOrganisation(address)', topicUint(1), wordAddress(TREASURY)), /FAIL state\.unclaimed-organisations/],
  ['a claimant in inventory', 'direct', returns('claimantOf(uint256)', topicAddress(TREASURY), wordUint(2000)), /FAIL state\.claimant-of-2000/],
  ['a missing ERC-2981 interface', 'direct', returns('supportsInterface(bytes4)', topicUint(0), '2a55205a'.padEnd(64, '0')), /FAIL state\.interface-0x2a55205a/],
  ['an answer of yes to every interface', 'direct', returns('supportsInterface(bytes4)', topicUint(1), 'f'.repeat(8).padEnd(64, '0')), /FAIL state\.interface-0xffffffff/],

  ['a receipt of other metadata', 'direct', returns('receiptOf(uint256)', sha256('x'), wordUint(3000)), /^FAIL state\.content-receipt-3000[^\n]*\nNo release/],
  ['a Keccak-256 content receipt', 'direct', (c) => returns('receiptOf(uint256)', keccakText(metadata(c.contract, 1)), wordUint(1))(c), /FAIL state\.content-receipt-1:/],
  ['metadata bytes that differ only in whitespace', 'direct', (c) => {
    const { [encodeCall('receiptOf(uint256)', wordUint(1))]: receipt } = c.calls;
    serveMetadata(c.calls, 1, `${metadata(c.contract, 1)} `);
    returns('receiptOf(uint256)', receipt, wordUint(1))(c);
  }, /FAIL state\.content-receipt-1:/],
  ...[
    { id: 2 }, { chainId: 1 }, { collection: STRANGER }, { name: 'place #2' }, { place_value: 2 }, { tile_id: 1 }, { holder_address: null }, { bound_key: TREASURY }, { extra: 1 }, { words: undefined },
  ].map((change) => [
    `metadata with ${Object.keys(change)[0]} ${Object.values(change)[0]}, though its receipt matches`, 'direct',
    (c) => serveMetadata(c.calls, 1, metadata(c.contract, 1, change)), /^FAIL state\.metadata-1:[^\n]*\nNo release/,
  ]),
  ['metadata that is not JSON', 'direct', (c) => serveMetadata(c.calls, 1530, 'place'), /FAIL state\.metadata-1530: .*got error/],
  ['a token URI that is not base64 JSON', 'direct', returns('tokenURI(uint256)', abiText('https://example.org/1'), wordUint(1)), /FAIL state\.metadata-1: .*not base64 JSON/],
  ['base64 a lenient decoder would accept', 'direct', returns('tokenURI(uint256)', abiText('data:application/json;base64,e3 0='), wordUint(1)), /FAIL state\.metadata-1: .*not canonical/],

  ['the wrong supply', 'direct', returns('totalSupply()', topicUint(2999)), /FAIL state\.total-supply/],
  ['a missing function', 'direct', returns('totalSupply()', '0x'), /FAIL state\.total-supply: .*got error/],
  ['an incomplete inventory', 'direct', (c) => returns('balanceOf(address)', topicUint(2999), wordAddress(c.contract))(c), /FAIL state\.inventory/],
  ['token 1 held elsewhere', 'direct', returns(OWNER, topicAddress(STRANGER), wordUint(1)), /FAIL state\.owner-of-1:/],
  ...[27, 800, 2500].map((id) => [
    `interior token ${id} held elsewhere`, 'direct', returns(OWNER, topicAddress(STRANGER), wordUint(id)), new RegExp(`FAIL state[.]owner-of-${id}:`),
  ]),
  ['token 3000 held elsewhere', 'direct', returns(OWNER, topicAddress(STRANGER), wordUint(3000)), /FAIL state\.owner-of-3000:/],
  ['a token 0', 'direct', returns(OWNER, (c) => topicAddress(c.contract), wordUint(0)), /FAIL state\.owner-of-0-reverts/],
  ['a token 3001', 'direct', returns(OWNER, (c) => topicAddress(c.contract), wordUint(3001)), /FAIL state\.owner-of-3001-reverts/],
  ['an RPC failure where a revert was expected', 'direct', (c) => {
    c.failing.add(encodeCall(OWNER, wordUint(0)));
  }, /FAIL state\.owner-of-0-reverts: .*missing trie node/],
  ['another on-chain root', 'direct', returns('individualsRoot()', hash('root')), /FAIL state\.individuals-root/],
  ['a refused member proof', 'direct', (c) => { c.isAllowed = () => topicUint(0); }, /FAIL state\.allowed-organisations-0x4e0f/],
  ['a contract that accepts any proof', 'direct', (c) => { c.isAllowed = () => topicUint(1); }, /FAIL state\.bogus-proof-refused[^]*FAIL state\.outsider-refused/],
  ['a royalty to another receiver', 'direct', royalty(STRANGER, twoPercent), /FAIL state\.royalty-1-at-0/],
  ['a 2.5% royalty', 'direct', royalty(TREASURY, (p) => (p * 25n) / 1000n), /FAIL state\.royalty-3000-at-10000/],
  ['a royalty that rounds up', 'direct', royalty(TREASURY, (p) => (p * 2n + 99n) / 100n), /FAIL state\.royalty-1-at-49/],
];
for (const [name, mode, edit, check] of REFUSALS) {
  test(`refuses ${name}, with no output`, () => refuses(chain(mode, edit), check));
}

test('refuses a reorg that moves or drops the receipt during verification', async () => {
  for (const later of [null, 'moved']) {
    const c = chain();
    const { rpc } = c;
    let reads = 0;
    c.rpc = async (method, params) => {
      const value = await rpc(method, params);
      if (method !== 'eth_getTransactionReceipt' || ++reads === 1) return value;
      return later && { ...value, blockHash: hash(later) };
    };
    await refuses(c, /^FAIL receipt\.still-in-block[^\n]*\nNo release/);
  }
});

test('every state read is pinned to the hash of the receipt block or its parent', async () => {
  const c = chain('create');
  const r = await run(c);
  assert.equal(r.code, 0, r.text);
  const calls = c.seen.filter(([method]) => method === 'eth_call');
  assert.ok(calls.length > 40);
  for (const [, params] of calls) assert.deepEqual(params[1], { blockHash: c.receipt.blockHash, requireCanonical: true });
  rmSync(r.dir, { recursive: true });
});

test('the two identical roots must occupy separate immutable slots', () => {
  const name = (...values) => nameImmutables(values.map((value) => ({ offsets: [0], value })),
    { profile: SEPOLIA, tree: tree(), founder: FOUNDER });
  const values = [SEPOLIA.root, SEPOLIA.root, topicAddress(FOUNDER), topicUint(SEPOLIA.chainId)];
  assert.equal(name(...values).ok, true);
  assert.deepEqual(name(...values).named.map((i) => i.name),
    ['individualsRoot', 'organisationsRoot', 'founder', 'accountDeploymentChainId']);
  for (const bad of [[], values.slice(1), [...values, SEPOLIA.root], [hash('x'), ...values.slice(1)]]) {
    assert.equal(name(...bad).ok, false);
  }
});

test('the packager refuses failed evidence and a foreign receipt', () => {
  const c = chain();
  const w = workspace(c);
  const deployment = { transactionHash: c.tx.hash };
  const write = (checks, receipt = c.receipt) =>
    writeRelease({ site: w.site, out: w.out, tree: tree(), receipt, deployment, evidence: { checks } });
  assert.throws(() => write([]), /no complete pass/);
  assert.throws(() => write([{ ok: true }, { ok: false }]), /no complete pass/);
  assert.throws(() => write([{ ok: true }], { transactionHash: hash('x') }), /not of the verified transaction/);
  assert.equal(existsSync(join(w.dir, 'release')), false);
  rmSync(w.dir, { recursive: true });
});

test('--deployer and --creator are enforced when given', async () => {
  await refuses(chain(), /FAIL creation\.deployer/, { extra: ['--deployer', STRANGER] });
  await refuses(chain('create2'), /FAIL creation\.issuer/, { extra: ['--creator', STRANGER] });
  const r = await run(chain('create2'), { extra: ['--creator', FACTORY, '--deployer', DEPLOYER] });
  assert.equal(r.code, 0, r.text);
});

test('a valid tree for any other allowlist is not the Sepolia tree', async () => {
  for (const key of ['individuals', 'organisations']) {
    const other = { root: keccakHex(STRANGER), proofs: { [STRANGER]: [] } };
    await refuses(chain(), new RegExp(`FAIL tree[.]${key}[.]root`), { treeJson: { ...tree(), [key]: other } });
  }
});

const editArtifact = (edit) => {
  const a = artifact();
  edit(a);
  return { artifactJson: a };
};
const swap = (flag, value) => (a) => a.map((x, i) => (a[i - 1] === flag ? value : x));
const drop = (flag) => (a) => a.filter((x, i) => x !== flag && a[i - 1] !== flag);
const BAD_INPUT = [
  [/--founder is required/, {}, drop('--founder')],
  [/--founder must be/, {}, swap('--founder', '0x' + '00'.repeat(20))],
  [/--founder cannot be/, {}, swap('--founder', chain().contract)],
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
  [/outside the runtime code/, editArtifact((a) => { a.deployedBytecode.immutableReferences[31][0].start = 190; })],
  [/not a zero placeholder/, editArtifact((a) => { a.deployedBytecode.immutableReferences[31][0].start = 0; })],
  [/overlapping immutable slots/, editArtifact((a) => { a.deployedBytecode.immutableReferences[32][0].start = 36; })],
  [/no immutables/, editArtifact((a) => { a.deployedBytecode.immutableReferences = {}; })],
  [/constructor is not Place\(bytes32,bytes32,address\)/, editArtifact((a) => { a.abi[0].inputs.push({ type: 'address' }); })],
  [/constructor is not Place\(bytes32,bytes32,address\)/, editArtifact((a) => { a.abi = []; })],
  [/constructor is not Place\(bytes32,bytes32,address\)/, editArtifact((a) => { a.abi[0].inputs.length = 1; })],
  [/compilationTarget is not src\/Place\.sol:Place/, editArtifact((a) => {
    a.metadata.settings.compilationTarget = { 'test/Place.sol': 'Place' };
  })],
  [/compilationTarget is not src\/Place\.sol:Place/, editArtifact((a) => { delete a.metadata; })],
  [/expected individuals and organisations/, { treeJson: tree().individuals }],
  [/does not lead to the root/, { treeJson: { ...tree(), individuals: { root: SEPOLIA.root, proofs: { [TREASURY]: [hash('x')] } } } }],
  [/appears twice/, { treeJson: { ...tree(), individuals: { root: SEPOLIA.root, proofs: { [TREASURY]: [], [TREASURY.toLowerCase()]: [] } } } }],
  [/no proofs/, { treeJson: { ...tree(), individuals: { root: SEPOLIA.root, proofs: {} } } }],
  [/proofs must be an object/, { treeJson: { ...tree(), organisations: { root: SEPOLIA.root } } }],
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
