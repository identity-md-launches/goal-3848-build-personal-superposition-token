// Parsing and rejection of the operator's files. Nothing here touches the network.
import { ZERO_ADDRESS, isAddress, isBytes, isBytes32, lower, merkleRootFrom } from './evm.mjs';

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}
const need = (ok, message) => {
  if (!ok) throw new InputError(message);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Foundry artifact of src/Place.sol:Place -> { creation, runtime, immutables: [[{start,length}]] } */
export function parseArtifact(json) {
  need(isObject(json) && Array.isArray(json.abi), 'artifact: expected a Foundry artifact with an abi');
  const target = json.metadata?.settings?.compilationTarget;
  need(
    isObject(target) && Object.keys(target).length === 1 && target['src/Place.sol'] === 'Place',
    'artifact: metadata compilationTarget is not src/Place.sol:Place',
  );
  const constructors = json.abi.filter((e) => e?.type === 'constructor');
  need(
    constructors.length === 1 && constructors[0].stateMutability === 'nonpayable' &&
      Array.isArray(constructors[0].inputs) &&
      JSON.stringify(constructors[0].inputs.map((i) => i?.type)) === '["bytes32","bytes32","address"]',
    'artifact: the constructor is not Place(bytes32,bytes32,address)',
  );
  const creation = json.bytecode?.object;
  const runtime = json.deployedBytecode?.object;
  for (const [name, code] of [['bytecode', creation], ['deployedBytecode', runtime]]) {
    need(typeof code === 'string' && code.length > 2, `artifact: ${name}.object is missing or empty`);
    need(isBytes(code), `artifact: ${name}.object is not linked 0x hex`);
  }
  const size = (runtime.length - 2) / 2;
  const refs = json.deployedBytecode.immutableReferences ?? {};
  need(isObject(refs), 'artifact: immutableReferences must be an object');
  const immutables = Object.entries(refs).map(([id, places]) => {
    need(Array.isArray(places) && places.length > 0, `artifact: immutable ${id} has no positions`);
    return places.map((place) => {
      const { start, length } = place ?? {};
      need(
        Number.isInteger(start) && start >= 0 && length === 32 && start + length <= size,
        `artifact: immutable ${id} is outside the runtime code`,
      );
      // solc emits zeros where an immutable goes; anything else would be hidden by the mask.
      need(
        /^0+$/.test(runtime.slice(2 + start * 2, 2 + (start + length) * 2)),
        `artifact: immutable ${id} is not a zero placeholder`,
      );
      return { start, length };
    });
  });
  need(immutables.length > 0, 'artifact: no immutables, expected two roots, founder and account chain');
  const offsets = immutables.flat().map(({ start }) => start).sort((a, b) => a - b);
  need(offsets.every((start, i) => !i || start >= offsets[i - 1] + 32), 'artifact: overlapping immutable slots');
  return { creation: lower(creation), runtime: lower(runtime), immutables };
}

/** Tree generator output -> { root, proofs } in lowercase, every proof recomputed against the root. */
function parseGroup(json, chainId) {
  need(isObject(json), 'tree: expected a JSON object {root, proofs}');
  need(isBytes32(json.root), 'tree: root must be 32-byte 0x hex');
  need(isObject(json.proofs), 'tree: proofs must be an object of address -> bytes32[]');
  if (json.chainId !== undefined) need(json.chainId === chainId, `tree: chainId ${json.chainId} is not ${chainId}`);
  const root = lower(json.root);
  const proofs = {};
  for (const [key, proof] of Object.entries(json.proofs)) {
    need(isAddress(key), `tree: ${key} is not an address`);
    const account = lower(key);
    need(!Object.hasOwn(proofs, account), `tree: ${account} appears twice`);
    need(Array.isArray(proof) && proof.every(isBytes32), `tree: the proof of ${account} must be an array of bytes32`);
    need(merkleRootFrom(account, proof) === root, `tree: the proof of ${account} does not lead to the root`);
    proofs[account] = proof.map(lower);
  }
  need(Object.keys(proofs).length > 0, 'tree: no proofs');
  return { root, proofs };
}

export function parseTree(json, chainId) {
  need(isObject(json) && json.individuals && json.organisations, 'tree: expected individuals and organisations');
  if (json.chainId !== undefined) need(json.chainId === chainId, `tree: chainId ${json.chainId} is not ${chainId}`);
  return {
    individuals: parseGroup(json.individuals, chainId),
    organisations: parseGroup(json.organisations, chainId),
  };
}

export function parseFounder(value) {
  need(isAddress(value) && lower(value) !== ZERO_ADDRESS, '--founder must be a nonzero 20-byte 0x address');
  return lower(value);
}

const CREATION_KEYS = {
  create2: ['method', 'creator', 'salt', 'constructorArgs'],
  create: ['method', 'creator', 'nonce'],
};
/** The deployer's statement of how a factory made the collection; every field is checked on chain later. */
export function parseCreation(json) {
  need(isObject(json) && Object.hasOwn(CREATION_KEYS, json.method), 'creation: method must be "create2" or "create"');
  const keys = CREATION_KEYS[json.method];
  for (const key of keys) need(json[key] !== undefined, `creation: ${key} is missing`);
  for (const key of Object.keys(json)) need(keys.includes(key), `creation: unknown field ${key}`);
  need(isAddress(json.creator), 'creation: creator must be an address');
  if (json.method === 'create') {
    need(Number.isSafeInteger(json.nonce) && json.nonce >= 0, 'creation: nonce must be a non-negative integer');
    return { method: 'create', creator: lower(json.creator), nonce: json.nonce };
  }
  need(isBytes32(json.salt), 'creation: salt must be bytes32 (the salt CREATE2 received)');
  need(isBytes(json.constructorArgs), 'creation: constructorArgs must be 0x hex (both roots and the padded founder)');
  return {
    method: 'create2',
    creator: lower(json.creator),
    salt: lower(json.salt),
    constructorArgs: lower(json.constructorArgs),
  };
}
