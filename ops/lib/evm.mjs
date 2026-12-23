// The few encodings the verifier needs: hex shapes, ABI words, address derivation, the Merkle rule.
import { keccakHex, keccakText } from './keccak.mjs';

export const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

export const isBytes = (v) => typeof v === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(v);
export const isAddress = (v) => typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v);
export const isBytes32 = (v) => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v);
export const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : v);

/** JSON-RPC quantity to a safe integer, or null when it is not one. */
export function quantity(v) {
  if (typeof v !== 'string' || !/^0x[0-9a-f]+$/i.test(v)) return null;
  const n = Number(BigInt(v));
  return Number.isSafeInteger(n) ? n : null;
}

export const wordUint = (n) => BigInt(n).toString(16).padStart(64, '0');
export const wordAddress = (a) => lower(a).slice(2).padStart(64, '0');
export const topicAddress = (a) => `0x${wordAddress(a)}`;
export const topicUint = (n) => `0x${wordUint(n)}`;
export const selector = (signature) => keccakText(signature).slice(0, 10);

export const encodeConstructor = (tree, founder) =>
  tree.individuals.root + tree.organisations.root.slice(2) + wordAddress(founder);

export const encodeCall = (signature, ...words) => selector(signature) + words.join('');
export const encodeMembership = (group, account, proof) =>
  encodeCall(
    `is${group}(address,bytes32[])`,
    wordAddress(account),
    wordUint(0x40),
    wordUint(proof.length),
    ...proof.map((p) => lower(p).slice(2)),
  );

/** Split return data into exactly `count` words; throws on any other length. */
export function words(data, count) {
  if (!isBytes(data) || data.length !== 2 + 64 * count) {
    throw new Error(`expected ${count * 32} return bytes, got ${isBytes(data) ? (data.length - 2) / 2 : 'malformed data'}`);
  }
  return Array.from({ length: count }, (_, i) => data.slice(2 + 64 * i, 66 + 64 * i).toLowerCase());
}
export const asUint = (word) => BigInt(`0x${word}`).toString();
export function asAddress(word) {
  if (!word.startsWith('0'.repeat(24))) throw new Error('return word is not an address');
  return `0x${word.slice(24)}`;
}
export function asBool(word) {
  const n = BigInt(`0x${word}`);
  if (n > 1n) throw new Error('return word is not a bool');
  return n === 1n;
}

/** Decode return data holding one ABI string to its bytes; only the canonical encoding is accepted. */
export function abiString(data) {
  const size = isBytes(data) ? (data.length - 2) / 2 : 0;
  if (size < 64 || BigInt(data.slice(0, 66)) !== 32n) throw new Error('return data is not one ABI string');
  const length = BigInt(`0x${data.slice(66, 130)}`);
  if (BigInt(size) !== 64n + ((length + 31n) / 32n) * 32n) throw new Error('ABI string length does not fit the return data');
  const body = Buffer.from(data.slice(130), 'hex');
  if (body.subarray(Number(length)).some((b) => b !== 0)) throw new Error('ABI string padding is not zero');
  return body.subarray(0, Number(length));
}

const JSON_URI = 'data:application/json;base64,';
/** The exact bytes inside a base64 JSON data URI; rejects anything a lenient base64 decoder would skip. */
export function dataUriBytes(uri) {
  const text = uri.toString('latin1');
  if (!text.startsWith(JSON_URI)) throw new Error('token URI is not base64 JSON');
  const encoded = text.slice(JSON_URI.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length === 0 || bytes.toString('base64') !== encoded) throw new Error('token URI base64 is not canonical');
  return bytes;
}

/** Address made by CREATE from `creator` at `nonce`. */
export function createAddress(creator, nonce) {
  let n = '80';
  if (nonce > 0) {
    const h = BigInt(nonce).toString(16);
    const body = h.length % 2 ? `0${h}` : h;
    n = nonce < 0x80 ? body : (0x80 + body.length / 2).toString(16) + body;
  }
  const payload = `94${lower(creator).slice(2)}${n}`;
  return `0x${keccakHex(`0x${(0xc0 + payload.length / 2).toString(16)}${payload}`).slice(26)}`;
}

/** Address made by CREATE2 (EIP-1014). */
export function create2Address(creator, salt, initCode) {
  return `0x${keccakHex(`0xff${lower(creator).slice(2)}${lower(salt).slice(2)}${keccakHex(initCode).slice(2)}`).slice(26)}`;
}

/** leaf = keccak256(abi.encodePacked(address)); parents hash the sorted pair. */
export function merkleRootFrom(account, proof) {
  return proof.reduce((node, sibling) => {
    const [a, b] = [node, lower(sibling)].sort();
    return keccakHex(a + b.slice(2));
  }, keccakHex(lower(account)));
}
