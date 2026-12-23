import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateGroups, generateTree, leafHash, normalizeAddress, verifyProof } from './tree.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const treasury = '0x4e0fA57Bde726079356537E2F34d671E9F41ADbc';
const treasuryLower = treasury.toLowerCase();
const singleRoot = '0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8';
const evenRoot = '0x3550b4f5791c93f1ba17171bad3f3bbf655ab0bc7658920c461d731e5e04298a';
const oddRoot = '0x4b6066360670c0b5703353d0c502f33684525e229cd01729deb0d74a80dd0995';
const equalPairRoot = '0xe06d44c422619c4488de3405e143c3a8abf8d6bca0a97ed3c30cd2980c5c2cc4';
const fixtureAddresses = JSON.parse(await readFile(join(here, 'five-member-addresses.json'), 'utf8'));

test('Sepolia single leaf is one Keccak of packed address and has empty proof', async () => {
  const expected = JSON.parse(await readFile(join(here, 'sepolia.json'), 'utf8'));
  assert.deepEqual(generateTree([treasury]), { root: singleRoot, proofs: { [treasuryLower]: [] } });
  assert.deepEqual(expected, generateTree([treasury]));
  assert.equal(leafHash(treasury), singleRoot);
  assert.equal(verifyProof(treasury, [], singleRoot), true);
  assert.notEqual(`0x${createHash('sha3-256').update(Buffer.from(treasuryLower.slice(2), 'hex')).digest('hex')}`, singleRoot);
});

test('four-member even tree has a cast-checked fixed root and bottom-up proofs', () => {
  const addresses = [...fixtureAddresses].map((x) => x.toLowerCase()).sort().slice(0, 4);
  const tree = generateTree(addresses);
  assert.equal(tree.root, evenRoot);
  assert.deepEqual(tree.proofs[addresses[0]], [
    '0x394bbf18120ea4515bd4d050640de15328cc4ced599ef8ae8db8dc7a5c0cebfc',
    '0x5a71aedfa2d20f978be9f1804f812dece77b1b1eb0e472d7ce0990bee95de114',
  ]);
  for (const address of addresses) assert.equal(verifyProof(address, tree.proofs[address], evenRoot), true);
});

test('named five-member odd tree promotes the tail and matches the fixed fixture', async () => {
  const expected = JSON.parse(await readFile(join(here, 'five-member.json'), 'utf8'));
  const tree = generateTree(fixtureAddresses);
  assert.equal(tree.root, oddRoot);
  assert.deepEqual(tree, expected);
  assert.deepEqual(tree.proofs['0xde709f2102306220921060314715629080e2fb77'], [evenRoot]);
  assert.deepEqual(Object.keys(tree.proofs), [...fixtureAddresses].map((x) => x.toLowerCase()).sort());
  for (const [address, proof] of Object.entries(tree.proofs)) {
    assert.equal(verifyProof(address, proof, tree.root), true);
  }
});

test('input order and accepted address case do not change bytes or proofs', () => {
  const expected = generateTree(fixtureAddresses);
  assert.deepEqual(generateTree([...fixtureAddresses].reverse()), expected);
  assert.equal(normalizeAddress('0x52908400098527886E0F7030069857D2E4169EE7'), fixtureAddresses[1]);
  assert.equal(normalizeAddress(treasury.toUpperCase().replace(/^0X/, '0x')), treasuryLower);
});

test('equal sibling is hashed, and wrong claimant, changed sibling or order fail', () => {
  assert.equal(verifyProof(treasury, [singleRoot], equalPairRoot), true);
  const tree = generateTree(fixtureAddresses);
  const address = '0x27b1fdb04752bbc536007a920d24acb045561c26';
  const proof = tree.proofs[address];
  assert.equal(verifyProof(treasury, proof, tree.root), false);
  const mutated = [...proof];
  mutated[0] = `0x${(BigInt(mutated[0]) ^ 1n).toString(16).padStart(64, '0')}`;
  assert.equal(verifyProof(address, mutated, tree.root), false);
  assert.equal(verifyProof(address, [...proof].reverse(), tree.root), false);
  assert.equal(verifyProof(address, [], tree.root), false);
});

test('reject invalid addresses, duplicate case variants, and array limits', () => {
  for (const bad of [null, 1, [], {}, '', '0x1234', `0x${'g'.repeat(40)}`, `0x${'0'.repeat(40)}`, '0X52908400098527886E0F7030069857D2E4169EE7']) {
    assert.throws(() => normalizeAddress(bad));
  }
  assert.throws(() => normalizeAddress('0x52908400098527886E0F7030069857D2E4169Ee7'), /checksum/);
  assert.throws(() => generateTree([]), /1\.\.3000/);
  assert.throws(() => generateTree({ addresses: [treasury] }), /JSON array/);
  assert.throws(() => generateTree(new Array(3001).fill(treasury)), /1\.\.3000/);
  assert.throws(() => generateTree([treasury, treasuryLower]), /duplicate/);
  assert.throws(() => generateTree([treasury, treasury.toUpperCase().replace(/^0X/, '0x')]), /duplicate/);
  const maximum = Array.from({ length: 3000 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
  assert.equal(Object.keys(generateTree(maximum).proofs).length, 3000);
});

test('proof verifier rejects malformed proof and root encodings', () => {
  for (const bad of [null, 3, '', '0x00', `0x${'z'.repeat(64)}`, `0X${'a'.repeat(64)}`]) {
    assert.throws(() => verifyProof(treasury, [], bad), /bytes32/);
    assert.throws(() => verifyProof(treasury, [bad], singleRoot), /bytes32/);
  }
  assert.throws(() => verifyProof(treasury, '[]', singleRoot), /proof must be an array/);
  assert.throws(() => verifyProof('0x1234', [], singleRoot), /address/);
});

test('CLI regenerates Sepolia and multi-member outputs byte for byte without a network', async () => {
  const scratch = resolve(repo, 'test/scratch');
  await mkdir(scratch, { recursive: true });
  const temp = await mkdtemp(join(scratch, 'tree-'));
  try {
    for (const name of ['sepolia', 'five-member']) {
      const output = join(temp, `${name}.json`);
      const run = spawnSync(process.execPath, [join(here, 'generate.mjs'), join(here, `${name}-addresses.json`), output], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(await readFile(output, 'utf8'), await readFile(join(here, `${name}.json`), 'utf8'));
    }
    const invalid = join(temp, 'invalid.json');
    const fail = spawnSync(process.execPath, [join(here, 'generate.mjs'), join(here, 'package.json'), invalid], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    await assert.rejects(readFile(invalid));
    const usage = spawnSync(process.execPath, [join(here, 'generate.mjs')], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /Usage:/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('generateGroups folds each pool to its own single-tree root and rejects cross-tree proofs', () => {
  const addresses = [...fixtureAddresses].map((x) => x.toLowerCase()).sort();
  const individuals = addresses.slice(0, 4);
  const organisations = [treasury];
  const groups = generateGroups(individuals, organisations);
  assert.deepEqual(groups.individuals, generateTree(individuals));
  assert.deepEqual(groups.organisations, generateTree(organisations));
  assert.equal(groups.individuals.root, evenRoot);
  assert.equal(groups.organisations.root, singleRoot);
  for (const address of individuals) {
    assert.equal(verifyProof(address, groups.individuals.proofs[address], groups.individuals.root), true);
    assert.equal(verifyProof(address, groups.individuals.proofs[address], groups.organisations.root), false);
  }
  assert.equal(verifyProof(treasury, groups.organisations.proofs[treasuryLower], groups.individuals.root), false);
});

test('generateGroups enforces non-empty lists, the 1470 cap, and the shared-address rule', () => {
  const addresses = [...fixtureAddresses].map((x) => x.toLowerCase()).sort();
  assert.throws(() => generateGroups([], [treasury]), /non-empty/);
  assert.throws(() => generateGroups([treasury], []), /non-empty/);
  const tooMany = Array.from({ length: 1471 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
  assert.throws(() => generateGroups(tooMany, [treasury]), /1470/);
  assert.throws(() => generateGroups([treasury], tooMany), /1470/);
  const maxAllowed = Array.from({ length: 1470 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
  assert.doesNotThrow(() => generateGroups(maxAllowed, [treasury]));
  assert.throws(() => generateGroups([treasury], [treasury]), /both lists/);
  assert.throws(() => generateGroups(addresses, [treasury, addresses[0]]), /both lists/);
  assert.doesNotThrow(() => generateGroups([treasury], [treasury], { allowShared: true }));
  assert.doesNotThrow(() => generateGroups(addresses, [treasury, addresses[0].toUpperCase().replace(/^0X/, '0x')], { allowShared: true }));
});

test('generateGroups is deterministic and independent of input order or case', () => {
  const addresses = [...fixtureAddresses].map((x) => x.toLowerCase()).sort();
  const a = generateGroups(addresses, [treasury]);
  const b = generateGroups([...addresses].reverse(), [treasury.toUpperCase().replace(/^0X/, '0x')]);
  assert.deepEqual(a, b);
});

test('CLI --individuals/--organisations/--out regenerates the committed Sepolia groups file and enforces the shared rule', async () => {
  const scratch = resolve(repo, 'test/scratch');
  await mkdir(scratch, { recursive: true });
  const temp = await mkdtemp(join(scratch, 'tree-groups-'));
  try {
    const output = join(temp, 'sepolia-groups.json');
    const run = spawnSync(process.execPath, [
      join(here, 'generate.mjs'),
      '--individuals', join(here, 'sepolia-addresses.json'),
      '--organisations', join(here, 'sepolia-addresses.json'),
      '--out', output,
      '--allow-shared',
    ], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(output, 'utf8'), await readFile(join(here, 'sepolia-groups.json'), 'utf8'));

    const rejected = join(temp, 'rejected.json');
    const shared = spawnSync(process.execPath, [
      join(here, 'generate.mjs'),
      '--individuals', join(here, 'sepolia-addresses.json'),
      '--organisations', join(here, 'sepolia-addresses.json'),
      '--out', rejected,
    ], { encoding: 'utf8' });
    assert.equal(shared.status, 1);
    assert.match(shared.stderr, /both lists/);
    await assert.rejects(readFile(rejected));

    const usage = spawnSync(process.execPath, [join(here, 'generate.mjs'), '--individuals', join(here, 'sepolia-addresses.json')], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /Usage:/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
