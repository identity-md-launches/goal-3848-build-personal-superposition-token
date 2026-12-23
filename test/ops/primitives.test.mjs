import assert from 'node:assert/strict';
import test from 'node:test';
import { asAddress, asBool, create2Address, createAddress, merkleRootFrom, quantity, selector, words } from '../../ops/lib/evm.mjs';
import { keccakBytes, keccakText } from '../../ops/lib/keccak.mjs';
import { RpcError, checkRpcUrl, createRpc } from '../../ops/lib/rpc.mjs';
import { SEPOLIA } from '../../ops/lib/verify.mjs';

test('keccak-256 matches known digests, including both sides of the 136-byte rate', () => {
  assert.equal(keccakText(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccakText('abc'), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  assert.equal(keccakText('Transfer(address,address,uint256)'), '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
  assert.equal(selector('ownerOf(uint256)'), '0x6352211e');
  // From `cast keccak` over that many 0x61 bytes.
  const expected = {
    135: '0x34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446',
    136: '0xa6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e',
    137: '0xd869f639c7046b4929fc92a4d988a8b22c55fbadb802c0c66ebcd484f1915f39',
    272: '0xcf7fcd4f705ee749930d19ca84561a9bf62516bd90a471545fa2f49fdc7e63c8',
    5000: '0x0cc854aed53cf0515b8b526168f364066fd2a3cf03ef62a0b4900f906202ecc5',
  };
  for (const [length, digest] of Object.entries(expected)) assert.equal(keccakBytes(Buffer.alloc(Number(length), 0x61)), digest);
});

test('CREATE and CREATE2 addresses match known examples', () => {
  const creator = '0x6ac7ea33f8831ea9dcc53393aaa88b25a785dbf0';
  // Nonces on each side of the RLP length changes, from `cast compute-address`.
  const byNonce = {
    0: '0xcd234a471b72ba2f1ccf0a70fcaba648a5eecd8d',
    1: '0x343c43a37d37dff08ae8c4a11544c718abb4fcf8',
    127: '0x06d9a77f5e4b311bae8d559db9cdb4df94104aa0',
    128: '0x08e190dcb7b73f5fcdabb43e102215c83659a76d',
    255: '0x3ef7c1a519e4b4431e317d7839340e3139b03c65',
    256: '0x3837c1ae70354f670550c746580199ac6a73cb0a',
    65536: '0xf666a819b370d38f44f2573464da3fba8479b917',
  };
  for (const [nonce, address] of Object.entries(byNonce)) assert.equal(createAddress(creator, Number(nonce)), address);
  // EIP-1014, example 5.
  assert.equal(
    create2Address('0x00000000000000000000000000000000deadbeef', `0x${'cafebabe'.padStart(64, '0')}`, '0xdeadbeef'),
    '0x60f3f640a8508fc6a86d45df051962668e1e8ac7',
  );
});

test('the brief root is the single packed-address leaf, and pairs are sorted', () => {
  const [account] = Object.keys(SEPOLIA.proofs);
  assert.equal(merkleRootFrom(account, []), SEPOLIA.root);
  const other = `0x${'22'.repeat(20)}`;
  assert.equal(merkleRootFrom(account, [merkleRootFrom(other, [])]), merkleRootFrom(other, [merkleRootFrom(account, [])]));
});

test('decoders reject malformed values', () => {
  assert.throws(() => words('0x', 1), /expected 32 return bytes, got 0/);
  assert.throws(() => asBool('2'.padStart(64, '0')), /not a bool/);
  assert.throws(() => asAddress('f'.repeat(64)), /not an address/);
  for (const bad of [undefined, null, 1, '1', '0x', '0xzz', `0x${'f'.repeat(20)}`]) assert.equal(quantity(bad), null);
});

test('only a public https endpoint is accepted', () => {
  assert.equal(checkRpcUrl('https://rpc.example.org/x').hostname, 'rpc.example.org');
  for (const bad of [
    'nope', 'http://rpc.example.org', 'https://u:p@rpc.example.org', 'https://localhost:8545', 'https://127.0.0.1',
    'https://[::1]', 'https://node.local',
  ]) assert.throws(() => checkRpcUrl(bad), /--rpc-url/, bad);
});

const reply = (body, status = 200) => ({ status, json: async () => body });

test('the RPC client refuses every method that is not a read, before sending', async () => {
  let sent = 0;
  const fetchImpl = async () => {
    sent++;
    return reply({ result: '0x1' });
  };
  const rpc = createRpc('https://rpc.example.org', { fetchImpl });
  for (const method of ['eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sign', 'personal_sign', 'anvil_setCode']) {
    await assert.rejects(rpc(method, []), /not a permitted read method/);
  }
  assert.equal(sent, 0);
  assert.equal(await rpc('eth_chainId', []), '0x1');
});

test('the RPC client retries limits, separates reverts from failures and hides its URL', async () => {
  const url = 'https://rpc.example.org/key123';
  const using = (...replies) =>
    createRpc(url, { backoffMs: 1, fetchImpl: async () => (replies.length > 1 ? replies.shift() : replies[0]) });
  const failing = (error) => using(reply({ error }))('eth_call', []);
  assert.equal(await using(reply({}, 429), reply({ result: '0x2' }))('eth_chainId', []), '0x2');
  assert.equal(await using(reply({ error: 'rate limit' }), reply({ result: '0x3' }))('eth_chainId', []), '0x3');
  await assert.rejects(using(reply({}, 503))('eth_chainId', []), /HTTP 503 after 4 attempts/);
  await assert.rejects(using(reply({ id: 1 }))('eth_chainId', []), /neither result nor error/);
  await assert.rejects(failing({ code: 3, message: 'execution reverted' }), (e) => e instanceof RpcError && e.reverted);
  await assert.rejects(
    failing({ code: -32000, message: `missing trie node at ${url}` }),
    (e) => !e.reverted && !e.message.includes('key123'),
  );
});
