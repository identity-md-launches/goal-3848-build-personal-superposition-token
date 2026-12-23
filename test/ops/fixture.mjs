// A synthetic chain held in memory. Nothing here came from a network; the RPC host in the tests does not exist.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  create2Address, createAddress, encodeCall, encodeMembership, merkleRootFrom, topicAddress, topicUint, wordAddress, wordUint,
} from '../../ops/lib/evm.mjs';
import { keccakText } from '../../ops/lib/keccak.mjs';
import { RpcError } from '../../ops/lib/rpc.mjs';
import { SEPOLIA } from '../../ops/lib/verify.mjs';

export const TREASURY = '0x4e0fA57Bde726079356537E2F34d671E9F41ADbc';
export const FACTORY = `0x${'fa'.repeat(20)}`;
export const DEPLOYER = `0x${'de'.repeat(20)}`;
export const STRANGER = `0x${'57'.repeat(20)}`;
const SALT = topicUint(7);
const NONCE = 5;
export const FOUNDER = `0x${'42'.repeat(20)}`;
const ARGS = SEPOLIA.root.slice(2).repeat(2) + wordAddress(FOUNDER);
export const hash = (text) => keccakText(`synthetic ${text}`);
const hex = (n) => `0x${n.toString(16)}`;

const zeros = '00'.repeat(32);
/** Shaped like the build of Place with four immutable slots and one repeat. The code itself is made up. */
export const artifact = () => ({
  abi: [{ type: 'constructor', stateMutability: 'nonpayable', inputs: [
    { name: 'individualsRoot_', type: 'bytes32' }, { name: 'organisationsRoot_', type: 'bytes32' },
    { name: 'founder_', type: 'address' },
  ] }],
  metadata: { settings: { compilationTarget: { 'src/Place.sol': 'Place' } } },
  bytecode: { object: '0x6080604052aabbcc' },
  deployedBytecode: {
    object: `0x6001${zeros}6002${zeros.repeat(4)}00`,
    immutableReferences: { 31: [{ start: 2, length: 32 }, { start: 36, length: 32 }],
      32: [{ start: 68, length: 32 }], 33: [{ start: 100, length: 32 }], 34: [{ start: 132, length: 32 }],
    },
  },
});
const root = SEPOLIA.root.slice(2);
export const goodCode = `0x6001${root}6002${ARGS}${wordUint(SEPOLIA.chainId)}00`;

export const abiText = (value) => {
  const bytes = Buffer.from(value);
  return `0x${wordUint(32)}${wordUint(bytes.length)}${bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
};
export const metadata = (contract, id, change = {}) => JSON.stringify({
  id, chainId: SEPOLIA.chainId, collection: contract, name: `place #${id}`, tile_id: null,
  holder_address: id <= 60 ? FOUNDER : null, words: null,
  place_value: 1, bound_key: null, ...change,
});
export const sha256 = (text) => `0x${createHash('sha256').update(text).digest('hex')}`;
/** Serve `text` as the metadata of `id`, with the receipt that matches it. */
export function serveMetadata(calls, id, text) {
  calls[encodeCall('tokenURI(uint256)', wordUint(id))] = abiText(`data:application/json;base64,${Buffer.from(text).toString('base64')}`);
  calls[encodeCall('receiptOf(uint256)', wordUint(id))] = sha256(text);
}

/** mode: 'direct', 'create2', 'create2 trailing' (made with one word too many) or 'create'. `edit(chain)` may change anything before it is served. */
export function chain(kind = 'direct', edit = () => {}) {
  const [mode, trailing] = kind.split(' ');
  const args = ARGS + (trailing ? '00'.repeat(32) : '');
  const contract = {
    direct: () => createAddress(DEPLOYER, NONCE),
    create: () => createAddress(FACTORY, NONCE),
    create2: () => create2Address(FACTORY, SALT, artifact().bytecode.object + args),
  }[mode]();
  const direct = mode === 'direct';
  const txHash = hash('tx');
  const blockHash = hash('block');
  const parentHash = hash('parent');
  const place = { transactionHash: txHash, blockHash, blockNumber: hex(100), transactionIndex: '0x1' };
  const calls = {
    [encodeCall('totalSupply()')]: topicUint(3000),
    [encodeCall('balanceOf(address)', wordAddress(contract))]: topicUint(2940),
    [encodeCall('balanceOf(address)', wordAddress(FOUNDER))]: topicUint(60),
    [encodeCall('founder()')]: topicAddress(FOUNDER),
    [encodeCall('individualsRoot()')]: SEPOLIA.root,
    [encodeCall('organisationsRoot()')]: SEPOLIA.root,
    [encodeCall('name()')]: abiText('place'),
    [encodeCall('symbol()')]: abiText('P$T'),
    [encodeCall('treasury()')]: topicAddress(TREASURY),
    [encodeCall('nextIndividualId()')]: topicUint(61),
    [encodeCall('nextOrganisationId()')]: topicUint(1531),
    [encodeCall('claimedOrganisation(address)', wordAddress(TREASURY))]: topicUint(0),
    [encodeCall('claimedIndividual(address)', wordAddress(TREASURY))]: topicUint(0),
  };
  for (const id of ['01ffc9a7', '80ac58cd', '5b5e139f', '2a55205a', 'ffffffff']) {
    calls[encodeCall('supportsInterface(bytes4)', id.padEnd(64, '0'))] = topicUint(id === 'ffffffff' ? 0 : 1);
  }
  for (const id of [1, 60, 61, 1530, 1531, 3000]) {
    serveMetadata(calls, id, metadata(contract, id));
  }

  const c = {
    contract,
    creation: {
      direct: undefined,
      create: { method: 'create', creator: FACTORY, nonce: NONCE },
      create2: { method: 'create2', creator: FACTORY, salt: SALT, constructorArgs: `0x${args}` },
    }[mode],
    factory: direct ? undefined : FACTORY,
    chainId: hex(SEPOLIA.chainId),
    genesis: { hash: SEPOLIA.genesisHash },
    head: hex(200),
    tx: {
      hash: txHash, from: DEPLOYER, to: direct ? null : FACTORY, nonce: hex(NONCE), blockHash, blockNumber: hex(100),
      transactionIndex: '0x1', input: direct ? artifact().bytecode.object + args : '0x12345678',
    },
    receipt: {
      ...place, from: DEPLOYER, to: direct ? null : FACTORY, status: '0x1', contractAddress: direct ? contract : null,
      gasUsed: '0x5208', type: '0x2', syntheticExtraField: 'kept as received',
      logs: [{
        ...place, address: contract, logIndex: '0x0', removed: false, data: topicUint(60),
        topics: [
          keccakText('ConsecutiveTransfer(uint256,uint256,address,address)'), topicUint(1), topicUint(0), topicAddress(FOUNDER),
        ],
      }, {
        ...place, address: contract, logIndex: '0x1', removed: false, data: topicUint(3000),
        topics: [
          keccakText('ConsecutiveTransfer(uint256,uint256,address,address)'), topicUint(61), topicUint(0), topicAddress(contract),
        ],
      }],
    },
    block: { hash: blockHash, parentHash, number: hex(100), timestamp: hex(1_800_000_000), transactions: [hash('other tx'), txHash] },
    canonicalHashes: [blockHash], // one entry per read of the block by number; the last one repeats
    code: { [contract]: goodCode, [FACTORY]: '0x60ff' },
    parentCode: {},
    nonces: { [parentHash]: hex(NONCE), [blockHash]: hex(NONCE + 1) },
    calls,
    failing: new Set(), // calldata for which the endpoint breaks instead of answering
    isAllowed: (account, proof) => topicUint(merkleRootFrom(account, proof) === SEPOLIA.root ? 1 : 0),
    royalty: (id, price) => `0x${wordAddress(TREASURY)}${wordUint((price * 2n) / 100n)}`,
    trace: { calls: [{ type: 'CREATE', from: FACTORY, to: contract, input: artifact().bytecode.object + args }] },
    seen: [],
  };
  edit(c);

  const owner = encodeCall('ownerOf(uint256)');
  const claimant = encodeCall('claimantOf(uint256)');
  c.rpc = async (method, params) => {
    c.seen.push([method, params]);
    switch (method) {
      case 'debug_traceTransaction': return c.trace;
      case 'eth_chainId': return c.chainId;
      case 'eth_blockNumber': return c.head;
      case 'eth_getTransactionByHash': return params[0] === txHash ? c.tx : null;
      case 'eth_getTransactionReceipt': return params[0] === txHash ? c.receipt : null;
      case 'eth_getBlockByHash': return params[0] === blockHash ? c.block : null;
      case 'eth_getBlockByNumber': {
        if (params[0] === '0x0') return c.genesis;
        const h = c.canonicalHashes.length > 1 ? c.canonicalHashes.shift() : c.canonicalHashes[0];
        return { ...c.block, hash: h };
      }
    }
    const at = params[1];
    if (at?.requireCanonical !== true || ![blockHash, parentHash].includes(at.blockHash)) throw new RpcError('state read not pinned');
    if (method === 'eth_getCode') return (at.blockHash === parentHash ? c.parentCode : c.code)[params[0]] ?? '0x';
    if (method === 'eth_getTransactionCount') return params[0] === FACTORY ? c.nonces[at.blockHash] : '0x0';
    if (method !== 'eth_call') throw new Error(`fixture has no ${method}`);
    const { to, data } = params[0];
    if (to !== contract) return '0x';
    if (c.failing.has(data)) throw new RpcError('missing trie node');
    if (data in calls) return calls[data];
    const arg = (i) => data.slice(10 + 64 * i, 74 + 64 * i);
    if (data.startsWith(owner) || data.startsWith(claimant)) {
      const id = Number(`0x${arg(0)}`);
      if (id >= 1 && id <= 3000) return data.startsWith(owner) ? topicAddress(id <= 60 ? FOUNDER : contract) : topicUint(0);
      throw new RpcError('execution reverted', { code: 3, reverted: true });
    }
    for (const group of ['Individual', 'Organisation']) {
      if (!data.startsWith(encodeCall(`is${group}(address,bytes32[])`))) continue;
      const account = `0x${arg(0).slice(24)}`;
      const proof = Array.from({ length: Number(`0x${arg(2)}`) }, (_, i) => `0x${arg(3 + i)}`);
      if (data !== encodeMembership(group, account, proof)) throw new RpcError('bad calldata');
      return c.isAllowed(account, proof);
    }
    if (data.startsWith(encodeCall('royaltyInfo(uint256,uint256)'))) return c.royalty(BigInt(`0x${arg(0)}`), BigInt(`0x${arg(1)}`));
    throw new RpcError('execution reverted', { code: 3, reverted: true });
  };
  return c;
}

export const tree = () => ({
  individuals: { root: SEPOLIA.root, proofs: { [TREASURY.toLowerCase()]: [] } },
  organisations: { root: SEPOLIA.root, proofs: { [TREASURY.toLowerCase()]: [] } },
});

/** A temporary workspace with the operator's files and a small site; returns paths and the argument list. */
export function workspace(c, { artifactJson = artifact(), treeJson = tree(), extra = [] } = {}) {
  const scratch = fileURLToPath(new URL('../scratch/', import.meta.url));
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'pst-ops-'));
  const put = (name, value) => {
    writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
    return join(dir, name);
  };
  const site = join(dir, 'site');
  mkdirSync(join(site, 'assets'), { recursive: true });
  writeFileSync(join(site, 'index.html'), '<!doctype html><title>fixture</title>');
  writeFileSync(join(site, 'assets', 'app.js'), 'export {};');
  for (const name of ['deployment.json', 'receipt.json']) writeFileSync(join(site, name), '{"placeholder":true}');
  const out = join(dir, 'release', 'sepolia');
  const argv = [
    '--rpc-url', 'https://rpc.fixture.invalid', '--tx', c.tx?.hash ?? hash('tx'), '--contract', c.contract, '--founder', FOUNDER,
    '--artifact', put('Place.json', artifactJson), '--tree', put('tree.json', treeJson), '--site', site, '--out', out,
  ];
  if (c.creation) argv.push('--factory', c.factory, '--creation', put('creation.json', c.creation));
  return { dir, site, out, argv: [...argv, ...extra] };
}
