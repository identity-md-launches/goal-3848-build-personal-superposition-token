// Read-only JSON-RPC over HTTPS. A method outside READ_METHODS is refused before anything is sent.
export const READ_METHODS = new Set([
  'eth_chainId',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_getTransactionCount',
  'eth_getCode',
  'eth_call',
  'debug_traceTransaction',
]);

export class RpcError extends Error {
  constructor(message, { code, reverted = false } = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.reverted = reverted;
  }
}

/** Accepts a public HTTPS endpoint only: a local node must never be able to feed a release. */
export function checkRpcUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('--rpc-url is not a URL');
  }
  if (url.protocol !== 'https:') throw new Error('--rpc-url must be https');
  if (url.username || url.password) throw new Error('--rpc-url must not carry credentials');
  const host = url.hostname;
  if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) || /\.(localhost|local|internal)$/.test(host)) {
    throw new Error('--rpc-url must name a public host');
  }
  return url;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @returns {(method: string, params: unknown[]) => Promise<unknown>} */
export function createRpc(url, { fetchImpl = fetch, attempts = 4, timeoutMs = 20_000, backoffMs = 500 } = {}) {
  const target = String(url);
  let id = 0;
  return async function rpc(method, params) {
    if (!READ_METHODS.has(method)) throw new RpcError(`${method} is not a permitted read method`);
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params });
    let failure;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(backoffMs * 2 ** (attempt - 1));
      let status;
      let reply;
      try {
        const res = await fetchImpl(target, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        if (status === 429 || status >= 500) {
          failure = `HTTP ${status}`;
          continue;
        }
        reply = await res.json();
      } catch (error) {
        failure = error.name === 'TimeoutError' ? 'timed out' : status ? `HTTP ${status} without JSON` : 'request failed';
        continue;
      }
      if (reply?.error) {
        // The endpoint may echo its own URL, which can hold an access key.
        const raw = typeof reply.error === 'string' ? reply.error : (reply.error.message ?? `error code ${reply.error.code}`);
        const message = String(raw).replaceAll(target, '<rpc>').slice(0, 300);
        if (reply.error.code === -32005 || /rate.?limit|too many requests/i.test(message)) {
          failure = message;
          continue;
        }
        const reverted = reply.error.code === 3 || /\brevert(ed)?\b/i.test(message);
        throw new RpcError(`${method}: ${message}`, { code: reply.error.code, reverted });
      }
      if (reply?.result === undefined) throw new RpcError(`${method}: HTTP ${status}, reply has neither result nor error`);
      return reply.result;
    }
    throw new RpcError(`${method}: ${failure} after ${attempts} attempts`);
  };
}
