import { keccak_256 } from './vendor/noble/sha3.js';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

function fromHex(hex) {
  return Uint8Array.from(Buffer.from(hex.slice(2), 'hex'));
}

function toHex(bytes) {
  return `0x${Buffer.from(bytes).toString('hex')}`;
}

function compareBytes(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function concat(a, b) {
  const result = new Uint8Array(a.length + b.length);
  result.set(a);
  result.set(b, a.length);
  return result;
}

function checksumAddress(lowerHex) {
  const address = lowerHex.slice(2);
  const digest = Buffer.from(keccak_256(new TextEncoder().encode(address))).toString('hex');
  let result = '0x';
  for (let i = 0; i < address.length; i++) {
    result += parseInt(digest[i], 16) >= 8 ? address[i].toUpperCase() : address[i];
  }
  return result;
}

/** Validate an EVM address, including EIP-55 when its hex letters use mixed case. */
export function normalizeAddress(value) {
  if (typeof value !== 'string' || !ADDRESS.test(value)) {
    throw new Error('address must be 0x followed by exactly 40 hex digits');
  }
  const lower = value.toLowerCase();
  if (lower === `0x${'0'.repeat(40)}`) throw new Error('zero address is not allowed');
  const body = value.slice(2);
  if (body !== body.toLowerCase() && body !== body.toUpperCase() && value !== checksumAddress(lower)) {
    throw new Error(`bad EIP-55 checksum: ${value}`);
  }
  return lower;
}

function decodeBytes32(value) {
  if (typeof value !== 'string' || !BYTES32.test(value)) {
    throw new Error('bytes32 must be 0x followed by exactly 64 hex digits');
  }
  return fromHex(value);
}

function pairHash(a, b) {
  return keccak_256(compareBytes(a, b) <= 0 ? concat(a, b) : concat(b, a));
}

/** Solidity-compatible leaf: keccak256(abi.encodePacked(account)). */
export function leafHash(address) {
  return toHex(keccak_256(fromHex(normalizeAddress(address))));
}

/** Fold a bottom-up proof with sorted pairs, independent of tree construction. */
export function verifyProof(address, proof, root) {
  let current = decodeBytes32(leafHash(address));
  if (!Array.isArray(proof)) throw new Error('proof must be an array');
  const expected = decodeBytes32(root);
  for (const sibling of proof) current = pairHash(current, decodeBytes32(sibling));
  return compareBytes(current, expected) === 0;
}

/** Canonical tree and proof bundle for 1..3000 distinct addresses. */
export function generateTree(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3000) {
    throw new Error('input must be a JSON array of 1..3000 addresses');
  }
  const addresses = input.map(normalizeAddress);
  if (new Set(addresses).size !== addresses.length) throw new Error('duplicate address');
  addresses.sort((a, b) => compareBytes(fromHex(a), fromHex(b)));

  const levels = [addresses.map((address) => decodeBytes32(leafHash(address)))];
  while (levels.at(-1).length > 1) {
    const level = levels.at(-1);
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? pairHash(level[i], level[i + 1]) : level[i]);
    }
    levels.push(next);
  }

  const root = toHex(levels.at(-1)[0]);
  const proofs = {};
  for (let i = 0; i < addresses.length; i++) {
    let index = i;
    const proof = [];
    for (const level of levels.slice(0, -1)) {
      const sibling = index ^ 1;
      if (sibling < level.length) proof.push(toHex(level[sibling]));
      index = Math.floor(index / 2);
    }
    if (!verifyProof(addresses[i], proof, root)) {
      throw new Error(`generated proof failed verification: ${addresses[i]}`);
    }
    proofs[addresses[i]] = proof;
  }
  return { root, proofs };
}

const GROUP_MAX = 1470;

/**
 * Two independent single-trees, one per pool, each in the same { root, proofs } shape as generateTree.
 * Rejects an empty list, a list over 1470 addresses, or an address shared by both lists unless allowShared is set.
 */
export function generateGroups(individuals, organisations, { allowShared = false } = {}) {
  for (const [name, list] of [['individuals', individuals], ['organisations', organisations]]) {
    if (!Array.isArray(list) || list.length < 1) throw new Error(`${name} must be a non-empty JSON array`);
    if (list.length > GROUP_MAX) throw new Error(`${name} must have at most ${GROUP_MAX} addresses`);
  }
  if (!allowShared) {
    const individualSet = new Set(individuals.map(normalizeAddress));
    for (const address of organisations.map(normalizeAddress)) {
      if (individualSet.has(address)) throw new Error(`address in both lists: ${address}`);
    }
  }
  return {
    individuals: generateTree(individuals),
    organisations: generateTree(organisations),
  };
}
