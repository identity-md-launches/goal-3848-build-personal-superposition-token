// Run after `forge build`: uses the real artifact, offline.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildExport } from '../../tools/deploy/export.mjs';

const path = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const TOOL = path('tools/deploy/export.mjs');
const ROOT = '0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8';
const FOUNDER = '0x' + 'aB'.repeat(20);
const ARGS = ROOT + ROOT.slice(2) + FOUNDER.slice(2).toLowerCase().padStart(64, '0');
const artifact = JSON.parse(readFileSync(path('out/Place.sol/Place.json'), 'utf8'));
const tree = JSON.parse(readFileSync(path('tools/tree/sepolia-groups.json'), 'utf8'));
const scratch = path('test/scratch/');
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, 'pst-export-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args) => spawnSync(process.execPath, [TOOL, '--founder', FOUNDER, ...args], { encoding: 'utf8', cwd: dir });

test('two runs and a written file are byte identical', () => {
  const first = execFileSync(process.execPath, [TOOL, '--founder', FOUNDER], { encoding: 'utf8', cwd: dir });
  assert.equal(execFileSync(process.execPath, [TOOL, '--founder', FOUNDER], { encoding: 'utf8', cwd: dir }), first);
  const out = join(dir, 'inputs.json');
  assert.equal(run('--out', out).status, 0);
  assert.equal(readFileSync(out, 'utf8'), first);
  assert.equal(run('--expect', out).status, 0);
});

test('export carries the artifact ABI, argument, digests and one deployment', () => {
  const e = buildExport(artifact, tree, FOUNDER);
  assert.deepEqual(e.abi, artifact.abi);
  assert.equal(e.chainId, 11155111);
  assert.equal(e.constructor.encodedArgs, ARGS);
  assert.equal(e.constructor.value, '0');
  assert.deepEqual(e.deployments, [{ contract: 'src/Place.sol:Place', constructorArgs: [ROOT, ROOT, FOUNDER.toLowerCase()], value: '0' }]);
  const init = Buffer.from(artifact.bytecode.object.slice(2) + ARGS.slice(2), 'hex');
  assert.equal(e.initCode.bytes, init.length);
  assert.equal(e.initCode.sha256, `0x${createHash('sha256').update(init).digest('hex')}`);
  assert.equal(e.creationCode.bytes, init.length - 96);
  assert.ok(e.sources['src/Place.sol'] && e.sources['src/collection/Encoding.sol']);
});

test('founder is explicit, nonzero and affects the init code', () => {
  const missing = spawnSync(process.execPath, [TOOL], { encoding: 'utf8', cwd: dir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--founder/);
  for (const bad of [undefined, '0x12', '0x' + '00'.repeat(20)]) {
    assert.throws(() => buildExport(artifact, tree, bad), /--founder/);
  }
  const a = buildExport(artifact, tree, FOUNDER);
  const b = buildExport(artifact, tree, Object.keys(tree.individuals.proofs)[0]);
  assert.notEqual(a.initCode.keccak256, b.initCode.keccak256);
  assert.deepEqual(a.constructor.inputs.map((i) => i.type), ['bytes32', 'bytes32', 'address']);
});

test('refuses a legacy tree or a change to either group', () => {
  assert.throws(() => buildExport(artifact, tree.individuals, FOUNDER), /tree:/);
  for (const key of ['individuals', 'organisations']) {
    for (const bad of [
      undefined, { ...tree[key], root: '0x' + '11'.repeat(32) }, { ...tree[key], proofs: {} },
      { ...tree[key], proofs: { ...tree[key].proofs, [FOUNDER]: [] } }, { ...tree[key], chainId: 1 },
    ]) assert.throws(() => buildExport(artifact, { ...tree, [key]: bad }, FOUNDER), /tree:/);
  }
});

test('refuses a stale or differently built artifact', () => {
  const changed = (edit) => {
    const copy = structuredClone(artifact);
    edit(copy);
    return copy;
  };
  const cases = [
    [(a) => { a.metadata.sources['src/Place.sol'].keccak256 = `0x${'00'.repeat(32)}`; }, /changed since the build/],
    [(a) => { a.metadata.settings.optimizer.runs = 1; }, /optimizer/],
    [(a) => { a.metadata.settings.evmVersion = 'prague'; }, /evmVersion/],
    [(a) => { a.metadata.settings.viaIR = true; }, /viaIR/],
    [(a) => { a.metadata.compiler.version = '0.8.30'; }, /compiler/],
    [(a) => { a.metadata.settings.compilationTarget = { 'src/Other.sol': 'Other' }; }, /compilation target/],
    [(a) => { a.abi.find((x) => x.type === 'constructor').inputs = []; }, /constructor/],
    [(a) => { a.bytecode.object = '0x__$lib$__'; }, /unlinked/],
  ];
  for (const [edit, message] of cases) assert.throws(() => buildExport(changed(edit), tree, FOUNDER), message);
});

test('failures exit 1 without writing; an existing output is kept', () => {
  const badTree = join(dir, 'tree.json');
  writeFileSync(badTree, JSON.stringify({ root: `0x${'11'.repeat(32)}`, proofs: {} }));
  const out = join(dir, 'never.json');
  assert.equal(run('--tree', badTree, '--out', out).status, 1);
  assert.equal(existsSync(out), false);
  const kept = join(dir, 'kept.json');
  writeFileSync(kept, 'keep');
  assert.equal(run('--out', kept).status, 1);
  assert.equal(run('--expect', kept).status, 1);
  assert.equal(readFileSync(kept, 'utf8'), 'keep');
});

test('the rehearsal script has no way to broadcast or sign', () => {
  const script = readFileSync(path('script/Sepolia.s.sol'), 'utf8');
  assert.doesNotMatch(script, /startBroadcast|vm\.|\.broadcast\(|privateKey|envUint|rpcUrl/i);
  assert.ok(script.includes(ROOT));
});
