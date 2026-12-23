// The verification itself. It takes an rpc(method, params) function, so tests drive it offline.
import { createHash } from 'node:crypto';
import {
  ZERO_ADDRESS, abiString, asAddress, asBool, asUint, create2Address, createAddress, dataUriBytes, encodeCall,
  encodeConstructor, encodeMembership, selector, isAddress, isBytes, isBytes32, lower, quantity, topicAddress, topicUint, wordAddress, wordUint, words,
} from './evm.mjs';
import { keccakHex, keccakText } from './keccak.mjs';

/** Every value here is fixed by the Sepolia brief. There is no mainnet profile, on purpose: see README.md. */
export const SEPOLIA = Object.freeze({
  chainId: 11155111,
  genesisHash: '0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9',
  explorer: 'https://sepolia.etherscan.io',
  treasury: '0x4e0fa57bde726079356537e2f34d671e9f41adbc',
  root: '0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8',
  proofs: Object.freeze({ '0x4e0fa57bde726079356537e2f34d671e9f41adbc': Object.freeze([]) }),
  name: 'place',
  symbol: 'P$T',
  supply: 3000,
  royaltyBps: 200n,
});

const CONSECUTIVE_TRANSFER = keccakText('ConsecutiveTransfer(uint256,uint256,address,address)');
const TRANSFER = keccakText('Transfer(address,address,uint256)');
const OUTSIDER = '0x00000000000000000000000000000000000a11ce';
const BOGUS_PROOF = [`0x${'11'.repeat(32)}`];
const SALE_PRICES = [0n, 49n, 50n, 10_000n, 12_345n, 10n ** 18n, 2n ** 256n - 1n];
const INTERFACES = { '01ffc9a7': true, '80ac58cd': true, '5b5e139f': true, '2a55205a': true, ffffffff: false };
const GROUPS = [
  { key: 'individuals', suffix: 'Individual', first: 61 },
  { key: 'organisations', suffix: 'Organisation', first: 1531 },
];

export class VerificationError extends Error {
  constructor(checks) {
    const failed = checks.filter((c) => !c.ok);
    super(`${failed.length} check(s) failed: ${failed.map((c) => c.name).join(', ')}`);
    this.name = 'VerificationError';
    this.checks = checks;
  }
}

class Checks {
  list = [];

  add(name, ok, expected, actual) {
    this.list.push({ name, ok: Boolean(ok), expected, actual: actual ?? null });
    return Boolean(ok);
  }

  /** Hex is compared without regard to case, everything else exactly. */
  equal(name, actual, expected) {
    const plain = (v) => (typeof v === 'string' && v.startsWith('0x') ? v.toLowerCase() : v);
    return this.add(name, plain(actual) === plain(expected), expected, actual);
  }

  /** For facts later checks depend on. */
  require(name, ok, expected, actual) {
    if (!this.add(name, ok, expected, actual)) this.stop();
  }

  /** Runs one comparison; an RPC or decoding failure becomes a failed check, so the other results survive. */
  async attempt(name, expected, fn) {
    try {
      return await fn();
    } catch (error) {
      return this.add(name, false, expected, `error: ${error.message}`);
    }
  }

  read(name, expected, fn) {
    return this.attempt(name, expected, async () => this.equal(name, await fn(), expected));
  }

  async reverts(name, fn) {
    const expected = 'execution reverted';
    try {
      this.add(name, false, expected, await fn());
    } catch (error) {
      // A transport failure is not a revert.
      const reverted = error.reverted === true;
      this.add(name, reverted, expected, reverted ? expected : `error: ${error.message}`);
    }
  }

  stop() {
    if (this.list.some((c) => !c.ok)) throw new VerificationError(this.list);
  }
}

/** Compare deployed code with the build, allowing differences only inside declared immutables. */
export function matchRuntime(artifact, code) {
  if (!isBytes(code) || code.length !== artifact.runtime.length) return { ok: false, reason: 'length differs', immutables: [] };
  const masked = Buffer.from(code.slice(2), 'hex');
  const immutables = [];
  for (const places of artifact.immutables) {
    const values = places.map(({ start, length }) => `0x${masked.subarray(start, start + length).toString('hex')}`);
    if (new Set(values).size !== 1) return { ok: false, reason: 'one immutable holds two values', immutables: [] };
    immutables.push({ offsets: places.map((p) => p.start), value: values[0] });
  }
  for (const { start, length } of artifact.immutables.flat()) masked.fill(0, start, start + length);
  const ok = `0x${masked.toString('hex')}` === artifact.runtime;
  return { ok, reason: ok ? 'match' : 'code differs outside immutables', immutables };
}

// Match a multiset. The two separate Sepolia root slots contain the same value.
// The getters below independently establish which root each claim path uses.
export function nameImmutables(immutables, { profile, tree, founder }) {
  const remaining = [
    ['individualsRoot', tree.individuals.root],
    ['organisationsRoot', tree.organisations.root],
    ['founder', topicAddress(founder)],
    ['accountDeploymentChainId', topicUint(profile.chainId)],
  ];
  const named = immutables.map((item) => {
    const index = remaining.findIndex(([, value]) => value === item.value);
    const name = index < 0 ? null : remaining.splice(index, 1)[0][0];
    return { ...item, name };
  });
  return { ok: remaining.length === 0 && named.every((item) => item.name), named };
}

const sha256 = (bytes) => `0x${createHash('sha256').update(bytes).digest('hex')}`;

async function checkTransaction(rpc, checks, { profile, transactionHash, confirmations }) {
  const chainId = quantity(await rpc('eth_chainId', []));
  checks.require('chain.id', chainId === profile.chainId, profile.chainId, chainId);
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  checks.require('chain.genesis', lower(genesis?.hash) === profile.genesisHash, profile.genesisHash, genesis?.hash);

  const tx = await rpc('eth_getTransactionByHash', [transactionHash]);
  const receipt = await rpc('eth_getTransactionReceipt', [transactionHash]);
  checks.require(
    'transaction.mined', tx && isBytes32(receipt?.blockHash), 'transaction and receipt in a block', receipt?.blockHash,
  );
  checks.require('receipt.status', receipt.status === '0x1', '0x1', receipt.status);
  checks.equal('transaction.hash', tx.hash, transactionHash);
  checks.equal('receipt.transactionHash', receipt.transactionHash, transactionHash);
  checks.equal('receipt.from', receipt.from, tx.from);
  checks.equal('receipt.to', receipt.to ?? null, tx.to ?? null);
  for (const key of ['blockHash', 'blockNumber', 'transactionIndex']) checks.equal(`transaction.${key}`, tx[key], receipt[key]);

  const number = quantity(receipt.blockNumber);
  const index = quantity(receipt.transactionIndex);
  checks.require('receipt.position', number > 0 && index !== null, 'block number and index', receipt.blockNumber);
  const block = await rpc('eth_getBlockByHash', [receipt.blockHash, false]);
  const canonical = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  checks.equal('block.canonical', canonical?.hash, receipt.blockHash);
  checks.require('block.found', isBytes32(block?.parentHash), 'block of the receipt', block?.hash);
  checks.equal('block.hash', block.hash, receipt.blockHash);
  checks.equal('block.number', block.number, receipt.blockNumber);
  checks.equal('block.contains-transaction', block.transactions?.[index], transactionHash);
  const head = quantity(await rpc('eth_blockNumber', []));
  const depth = head === null ? 0 : head - number + 1;
  // A pass records only the threshold, so two runs over one deployment give identical evidence.
  const enough = `at least ${confirmations}`;
  checks.add('block.confirmations', depth >= confirmations, enough, depth >= confirmations ? enough : depth);
  checks.stop();
  return { tx, receipt, block, number };
}

async function checkCreation(rpc, checks, request, { tx, receipt, block }) {
  const { contract, artifact, factory, creator, creation, deployer } = request;
  const expectedArgs = encodeConstructor(request.tree, request.founder);
  if (deployer) checks.equal('creation.deployer', tx.from, deployer);
  const parent = { blockHash: block.parentHash, requireCanonical: true };
  const here = { blockHash: block.hash, requireCanonical: true };
  await checks.read('creation.no-code-before', '0x', () => rpc('eth_getCode', [contract, parent]));

  if (!tx.to) {
    checks.add(
      'creation.mode', !factory && !creation, 'direct creation without factory inputs',
      factory || creation ? 'factory inputs given' : 'direct',
    );
    checks.equal('creation.receipt-address', receipt.contractAddress, contract);
    const nonce = quantity(tx.nonce);
    const derived = nonce === null || !isAddress(tx.from) ? null : createAddress(tx.from, nonce);
    checks.equal('creation.derived-address', derived, contract);
    const input = isBytes(tx.input) ? lower(tx.input) : '0x';
    const matches = input.startsWith(artifact.creation);
    checks.add('creation.initcode', matches, 'build creation code, then constructor arguments', matches ? 'match' : 'differs');
    const constructorArgs = matches ? `0x${input.slice(artifact.creation.length)}` : null;
    // Exact: Solidity ignores bytes after the last argument, so a trailing tail would deploy and work.
    const exact = matches && checks.equal('creation.constructor-args', constructorArgs, expectedArgs);
    return {
      mode: 'direct', deployer: lower(tx.from), creator: lower(tx.from), nonce, constructorArgs,
      initCodeHash: keccakHex(input), initCodeVerified: exact,
    };
  }

  checks.require(
    'creation.mode', factory && creation, '--factory and --creation, since the transaction calls a contract',
    factory && creation ? 'factory' : 'factory inputs missing',
  );
  checks.equal('creation.factory', tx.to, factory);
  checks.equal('creation.receipt-address', receipt.contractAddress ?? null, null);
  checks.equal('creation.issuer', creation.creator, creator ?? factory);
  for (const [name, address] of [['factory', factory], ['issuer', creation.creator]]) {
    const label = `creation.${name}-is-contract`;
    await checks.attempt(label, 'contract code', async () => {
      const code = await rpc('eth_getCode', [address, here]);
      const present = isBytes(code) && code !== '0x';
      checks.add(label, present, 'contract code', present ? `${(code.length - 2) / 2} bytes` : code);
    });
  }
  const base = { mode: 'factory', deployer: lower(tx.from), factory: lower(factory), ...creation };
  if (creation.method === 'create2') {
    const initCode = artifact.creation + creation.constructorArgs.slice(2);
    const exact = checks.equal('creation.constructor-args', creation.constructorArgs, expectedArgs);
    const derived = checks.equal('creation.derived-address', create2Address(creation.creator, creation.salt, initCode), contract);
    return { ...base, initCodeHash: keccakHex(initCode), initCodeVerified: exact && derived };
  }
  checks.equal('creation.derived-address', createAddress(creation.creator, creation.nonce), contract);
  // A CREATE address commits only to creator and nonce. Also inspect the actual CREATE frame.
  const label = 'creation.nonce-used-in-block';
  await checks.attempt(label, 'issuer nonce spent in this block', async () => {
    const before = quantity(await rpc('eth_getTransactionCount', [creation.creator, parent]));
    const after = quantity(await rpc('eth_getTransactionCount', [creation.creator, here]));
    const spent = before !== null && after !== null && before <= creation.nonce && creation.nonce < after;
    checks.add(label, spent, `${before} <= nonce < ${after}`, creation.nonce);
  });
  const trace = await rpc('debug_traceTransaction', [request.transactionHash, { tracer: 'callTracer' }]);
  const frames = [trace];
  const matches = [];
  while (frames.length) {
    const frame = frames.pop();
    if (frame?.type === 'CREATE' && !frame.error && lower(frame.from) === creation.creator &&
        lower(frame.to) === contract) matches.push(frame);
    for (const child of frame?.calls ?? []) frames.push(child);
  }
  checks.require('creation.trace', matches.length === 1, 'one successful CREATE of Place', matches.length);
  const initCode = artifact.creation + expectedArgs.slice(2);
  const exact = lower(matches[0].input) === initCode;
  checks.add('creation.constructor-args', exact, 'exact build and three arguments', exact ? 'match' : 'differs');
  return { ...base, constructorArgs: expectedArgs, initCodeHash: keccakHex(initCode), initCodeVerified: exact };
}

function checkEvents(checks, { profile, contract, founder }, { receipt }) {
  const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
  const inReceipt = (l) =>
    l.removed !== true &&
    lower(l.transactionHash) === lower(receipt.transactionHash) &&
    lower(l.blockHash) === lower(receipt.blockHash);
  checks.add('event.logs-belong-to-receipt', logs.every(inReceipt), 'every log in this transaction and block', `${logs.length} log(s)`);
  const own = (topic) => logs.filter((l) => lower(l.address) === contract && lower(l.topics?.[0]) === topic);
  const batch = own(CONSECUTIVE_TRANSFER);
  checks.equal('event.consecutive-transfer-count', batch.length, 2);
  checks.equal('event.no-other-transfer', own(TRANSFER).length, 0);
  checks.equal('event.no-claim', own(keccakText('Claimed(address,uint256)')).length, 0);
  if (batch.length !== 2) return;
  for (const [i, start, end, recipient] of [[0, 1, 60, founder], [1, 61, profile.supply, contract]]) {
    const expected = [CONSECUTIVE_TRANSFER, topicUint(start), topicAddress(ZERO_ADDRESS), topicAddress(recipient), topicUint(end)];
    checks.equal(`event.consecutive-transfer-${start}`, [...batch[i].topics, batch[i].data].join(' '), expected.join(' '));
  }
}

async function checkState(rpc, checks, { profile, contract, artifact, tree, founder }, { block }) {
  const at = { blockHash: block.hash, requireCanonical: true };
  const code = await rpc('eth_getCode', [contract, at]);
  const present = isBytes(code) && code !== '0x';
  checks.require('code.present', present, 'runtime code', present ? 'runtime code' : code);
  const runtime = matchRuntime(artifact, code);
  checks.add('code.matches-build', runtime.ok, 'match', runtime.reason);
  const { ok: known, named } = nameImmutables(runtime.immutables, { profile, tree, founder });
  checks.add(
    'code.immutables', known, 'both roots, founder and account chain',
    known ? 'both roots, founder and account chain' : named.map((i) => i.value).join(' ') || 'none',
  );

  const call = async (data, count) => words(await rpc('eth_call', [{ to: contract, data }, at]), count);
  const bytes = async (data) => abiString(await rpc('eth_call', [{ to: contract, data }, at]));
  const ownerSelector = selector('ownerOf(uint256)');
  const claimantSelector = selector('claimantOf(uint256)');
  const addressAt = async (prefix, id) => asAddress((await call(prefix + wordUint(id), 1))[0]);
  const supply = String(profile.supply);

  await checks.read('state.name', profile.name, async () => (await bytes(encodeCall('name()'))).toString());
  await checks.read('state.symbol', profile.symbol, async () => (await bytes(encodeCall('symbol()'))).toString());
  await checks.read('state.treasury', profile.treasury, async () => asAddress((await call(encodeCall('treasury()'), 1))[0]));
  for (const [id, expected] of Object.entries(INTERFACES)) {
    await checks.read(`state.interface-0x${id}`, expected, async () =>
      asBool((await call(encodeCall('supportsInterface(bytes4)', id.padEnd(64, '0')), 1))[0]));
  }
  await checks.read('state.founder', founder, async () => asAddress((await call(encodeCall('founder()'), 1))[0]));
  await checks.read('state.total-supply', supply, async () => asUint((await call(encodeCall('totalSupply()'), 1))[0]));
  for (const [name, account, balance] of [['inventory', contract, '2940'], ['founder-balance', founder, '60']]) {
    await checks.read(`state.${name}`, balance, async () =>
      asUint((await call(encodeCall('balanceOf(address)', wordAddress(account)), 1))[0]));
  }

  for (const { key, suffix, first } of GROUPS) {
    const member = async (account, proof) => asBool((await call(encodeMembership(suffix, account, proof), 1))[0]);
    await checks.read(`state.${key}-root`, tree[key].root, async () =>
      `0x${(await call(encodeCall(`${key}Root()`), 1))[0]}`);
    await checks.read(`state.${key}-next-id`, String(first), async () =>
      asUint((await call(encodeCall(`next${suffix}Id()`), 1))[0]));
    for (const [account, proof] of Object.entries(tree[key].proofs)) {
      await checks.read(`state.allowed-${key}-${account}`, true, () => member(account, proof));
      await checks.read(`state.unclaimed-${key}-${account}`, false, async () =>
        asBool((await call(encodeCall(`claimed${suffix}(address)`, wordAddress(account)), 1))[0]));
      await checks.read(`state.bogus-proof-refused-${key}-${account}`, false, () => member(account, BOGUS_PROOF));
    }
    await checks.read(`state.outsider-refused-${key}`, false, () => member(OUTSIDER, []));
  }

  // Bound concurrency and preserve deterministic evidence order even if replies arrive out of order.
  for (let start = 1; start <= profile.supply; start += 4) {
    const ids = Array.from({ length: Math.min(4, profile.supply - start + 1) }, (_, i) => start + i);
    const reads = ids.flatMap((id) => [
      { name: `state.owner-of-${id}`, expected: id <= 60 ? founder : contract, call: addressAt(ownerSelector, id) },
      { name: `state.claimant-of-${id}`, expected: ZERO_ADDRESS, call: addressAt(claimantSelector, id) },
    ]);
    const results = await Promise.allSettled(reads.map((read) => read.call));
    for (const [i, result] of results.entries()) {
      const { name, expected } = reads[i];
      checks.equal(name, result.status === 'fulfilled' ? result.value : `error: ${result.reason}`, expected);
    }
  }
  for (const id of [0, profile.supply + 1]) {
    await checks.reverts(`state.owner-of-${id}-reverts`, () => addressAt(ownerSelector, id));
  }

  for (const id of [1, profile.supply]) {
    for (const price of SALE_PRICES) {
      const expected = `${profile.treasury} ${(price * profile.royaltyBps) / 10_000n}`;
      await checks.read(`state.royalty-${id}-at-${price}`, expected, async () => {
        const [to, amount] = await call(encodeCall('royaltyInfo(uint256,uint256)', wordUint(id), wordUint(price)), 2);
        return `${asAddress(to)} ${asUint(amount)}`;
      });
    }
  }

  // Content receipts are SHA-256 of the metadata bytes. They are unrelated to the Keccak-256 runtime codeHash.
  const contentReceipts = [];
  for (const id of [1, 60, 61, 1530, 1531, 3000]) {
    const label = `state.metadata-${id}`;
    const expected = {
      id, chainId: profile.chainId, collection: contract, name: `place #${id}`,
      tile_id: null, holder_address: id <= 60 ? founder : null, words: null, place_value: 1, bound_key: null,
    };
    await checks.attempt(label, JSON.stringify(expected), async () => {
      const content = dataUriBytes(await bytes(encodeCall('tokenURI(uint256)', wordUint(id))));
      const digest = sha256(content);
      await checks.read(`state.content-receipt-${id}`, digest, async () =>
        `0x${(await call(encodeCall('receiptOf(uint256)', wordUint(id)), 1))[0]}`);
      contentReceipts.push({ id, sha256: digest, byteLength: content.length });
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
      const json = JSON.parse(text);
      const ok = JSON.stringify(json) === JSON.stringify(expected);
      checks.add(label, ok, JSON.stringify(expected), ok ? JSON.stringify(expected) : text.slice(0, 500));
    });
  }
  return { codeHash: keccakHex(code), codeSize: (code.length - 2) / 2, immutables: named, contentReceipts };
}

/**
 * Verify one deployment. Resolves only when every check passed; otherwise throws VerificationError with all results.
 * @returns {Promise<{ receipt: object, deployment: object, evidence: object }>}
 */
export async function verifyDeployment(rpc, input) {
  const checks = new Checks();
  const request = {
    ...input,
    profile: input.profile ?? SEPOLIA,
    confirmations: input.confirmations ?? 12,
    founder: lower(input.founder),
    contract: lower(input.contract),
    transactionHash: lower(input.transactionHash),
  };
  const { profile, tree, contract, transactionHash, founder } = request;
  checks.require('founder', isAddress(founder) && founder !== ZERO_ADDRESS && founder !== contract,
    'explicit nonzero founder distinct from collection', founder);
  for (const { key } of GROUPS) {
    checks.equal(`tree.${key}.root`, tree[key].root, profile.root);
    checks.equal(`tree.${key}.proofs`, JSON.stringify(tree[key].proofs), JSON.stringify(profile.proofs));
  }
  checks.stop();

  const mined = await checkTransaction(rpc, checks, request);
  const creation = await checkCreation(rpc, checks, request, mined);
  checkEvents(checks, request, mined);
  const code = await checkState(rpc, checks, request, mined);

  // The reads above took time; the block must still be the canonical one and the receipt still in it.
  const again = await rpc('eth_getBlockByNumber', [mined.receipt.blockNumber, false]);
  checks.equal('block.still-canonical', again?.hash, mined.block.hash);
  const receiptAgain = await rpc('eth_getTransactionReceipt', [transactionHash]);
  checks.equal('receipt.still-in-block', receiptAgain?.blockHash, mined.block.hash);
  checks.stop();

  const deployment = {
    chainId: profile.chainId,
    contract,
    transactionHash,
    blockNumber: mined.number,
    individualsRoot: tree.individuals.root,
    organisationsRoot: tree.organisations.root,
    founder,
    codeHash: code.codeHash,
  };
  const evidence = {
    schema: 'pst-deployment-evidence@1',
    ...deployment,
    blockHash: lower(mined.block.hash),
    blockTimestamp: quantity(mined.block.timestamp),
    codeSize: code.codeSize,
    immutables: code.immutables,
    contentReceipts: code.contentReceipts,
    creation,
    checks: checks.list,
    explorer: {
      transaction: `${profile.explorer}/tx/${transactionHash}`,
      contract: `${profile.explorer}/address/${contract}`,
      block: `${profile.explorer}/block/${mined.number}`,
    },
  };
  return { receipt: mined.receipt, deployment, evidence };
}
