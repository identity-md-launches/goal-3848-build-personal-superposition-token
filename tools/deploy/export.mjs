#!/usr/bin/env node
// Offline export of the reviewed launch inputs for src/Place.sol:Place. Reads local files only; never signs or sends.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { encodeConstructor } from '../../ops/lib/evm.mjs';
import { parseFounder, parseTree } from '../../ops/lib/inputs.mjs';
import { generateTree } from '../tree/tree.mjs';
import { keccak_256 } from '../tree/vendor/noble/sha3.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TREASURY = '0x4e0fA57Bde726079356537E2F34d671E9F41ADbc';
const ROOT = '0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8';
const SOURCE = 'src/Place.sol';
const NAME = 'Place';
const SOLC = '0.8.26+commit.8a97fa7a';

const need = (ok, message) => {
  if (!ok) throw new Error(message);
};
const hex = (bytes) => `0x${Buffer.from(bytes).toString('hex')}`;
const keccak = (bytes) => hex(keccak_256(Uint8Array.from(bytes)));
const sha256 = (bytes) => `0x${createHash('sha256').update(bytes).digest('hex')}`;
const digest = (bytes) => ({ bytes: bytes.length, keccak256: keccak(bytes), sha256: sha256(bytes) });
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function code(object, name) {
  need(typeof object === 'string' && /^0x(?:[0-9a-fA-F]{2})+$/.test(object), `artifact: ${name} is empty or unlinked`);
  return Buffer.from(object.slice(2), 'hex');
}

function checkTree(tree) {
  const expected = generateTree([TREASURY]);
  need(expected.root === ROOT, 'tree: generator disagrees with the pinned root');
  need(tree.root === ROOT, `tree: root ${tree.root} is not the Sepolia singleton root`);
  need(same(tree.proofs, expected.proofs), 'tree: proofs must be exactly the treasury with an empty proof');
}

export function buildExport(artifact, groups, founderAddress, rootDir = ROOT_DIR) {
  const founder = parseFounder(founderAddress);
  const tree = parseTree(groups, 11155111);
  checkTree(tree.individuals);
  checkTree(tree.organisations);
  const meta = artifact.metadata;
  need(meta?.settings && meta.sources && meta.compiler, 'artifact: metadata is missing; use a `forge build` artifact');
  const s = meta.settings;
  need(same(s.compilationTarget, { [SOURCE]: NAME }), `artifact: compilation target is not ${SOURCE}:${NAME}`);
  need(meta.compiler.version === SOLC, `artifact: compiler ${meta.compiler.version}, expected ${SOLC}`);
  need(s.optimizer?.enabled === true && s.optimizer.runs === 200, 'artifact: optimizer must be on with 200 runs');
  need(s.evmVersion === 'cancun', 'artifact: evmVersion must be cancun');
  need(!s.viaIR, 'artifact: viaIR must be off');
  need(s.metadata?.bytecodeHash === 'none' && s.metadata.appendCBOR === false, 'artifact: metadata hash/CBOR must be off');
  need(Object.keys(s.libraries ?? {}).length === 0, 'artifact: libraries are not supported');

  // A stale artifact is one whose recorded source hashes differ from the checkout.
  const sources = {};
  need(meta.sources[SOURCE], `artifact: ${SOURCE} is not among the sources`);
  for (const path of Object.keys(meta.sources).sort()) {
    need(!isAbsolute(path) && !path.split('/').includes('..'), `artifact: source ${path} leaves the checkout`);
    const actual = keccak(readFileSync(join(rootDir, path)));
    need(actual === meta.sources[path].keccak256, `artifact: ${path} changed since the build; run forge build`);
    sources[path] = actual;
  }

  need(Array.isArray(artifact.abi), 'artifact: abi is missing');
  const constructors = artifact.abi.filter((e) => e.type === 'constructor');
  need(
    constructors.length === 1 && constructors[0].stateMutability === 'nonpayable' &&
      same(constructors[0].inputs.map((i) => i.type), ['bytes32', 'bytes32', 'address']),
    'artifact: constructor must be a nonpayable Place(bytes32,bytes32,address)',
  );

  const creation = code(artifact.bytecode?.object, 'bytecode');
  const runtime = code(artifact.deployedBytecode?.object, 'deployedBytecode');
  const args = Buffer.from(encodeConstructor(tree, founder).slice(2), 'hex');
  const initCode = Buffer.concat([creation, args]);
  need(runtime.length <= 24576, `runtime code is ${runtime.length} bytes, over the 24576 limit`);
  need(initCode.length <= 49152, `init code is ${initCode.length} bytes, over the 49152 limit`);

  const contract = `${SOURCE}:${NAME}`;
  return {
    schema: 'pst-launch-inputs@1',
    contractName: NAME,
    source: SOURCE,
    chainId: 11155111,
    compiler: {
      version: meta.compiler.version,
      optimizer: { enabled: true, runs: 200 },
      evmVersion: 'cancun',
      viaIR: false,
      bytecodeHash: 'none',
      cborMetadata: false,
      remappings: s.remappings ?? [],
    },
    sources,
    constructor: {
      inputs: constructors[0].inputs.map(({ name, type }) => ({ name, type })),
      encodedArgs: hex(args),
      value: '0',
    },
    creationCode: digest(creation),
    initCode: digest(initCode),
    // Immutables are zero in this template, so it is not the hash of deployed code.
    runtimeTemplate: digest(runtime),
    deployments: [{ contract, constructorArgs: [tree.individuals.root, tree.organisations.root, founder], value: '0' }],
    abiSha256: sha256(Buffer.from(JSON.stringify(artifact.abi))),
    abi: artifact.abi,
  };
}

function main() {
  const { values } = parseArgs({
    options: { founder: { type: 'string' }, artifact: { type: 'string' }, tree: { type: 'string' }, out: { type: 'string' }, expect: { type: 'string' } },
  });
  const artifact = readJson(values.artifact ?? join(ROOT_DIR, 'out/Place.sol/Place.json'));
  const tree = readJson(values.tree ?? join(ROOT_DIR, 'tools/tree/sepolia-groups.json'));
  const text = `${JSON.stringify(buildExport(artifact, tree, values.founder), null, 2)}\n`;
  if (values.expect) {
    need(readFileSync(values.expect, 'utf8') === text, `export differs from the reviewed file ${values.expect}`);
  }
  if (values.out) writeFileSync(values.out, text, { flag: 'wx' });
  else process.stdout.write(text);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Export failed: ${error.message}`);
    process.exitCode = 1;
  }
}
