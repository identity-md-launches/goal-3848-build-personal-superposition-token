#!/usr/bin/env node
// Read-only Sepolia deployment verifier and site packager. See ops/README.md.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isAddress, isBytes32, lower } from './lib/evm.mjs';
import { InputError, parseArtifact, parseCreation, parseFounder, parseTree } from './lib/inputs.mjs';
import { checkPackagePaths, writeRelease } from './lib/package.mjs';
import { checkRpcUrl, createRpc } from './lib/rpc.mjs';
import { SEPOLIA, VerificationError, verifyDeployment } from './lib/verify.mjs';

const USAGE = `Usage: node ops/verify-deployment.mjs --rpc-url <https url> --tx <hash> --contract <address>
         --artifact <Place.json> --tree <sepolia-groups.json> --founder <address>
         [--factory <address> --creation <creation.json> [--creator <address>]]
         [--deployer <address>] [--confirmations <n>] [--site <dir> --out <new dir>]

Reads Sepolia (11155111) only. Without --site and --out it verifies and writes nothing.
Exit codes: 0 verified, 1 a check, an RPC read or the write failed, 2 bad input.`;

const text = { type: 'string' };
const OPTIONS = {
  'rpc-url': text, tx: text, contract: text, artifact: text, tree: text, founder: text, factory: text, creation: text, creator: text,
  deployer: text, confirmations: text, site: text, out: text, help: { type: 'boolean' },
};

function readJson(name, path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new InputError(`${name}: ${error.code === 'ENOENT' ? 'file not found' : 'not readable JSON'}`);
  }
}

export function parseInputs(argv) {
  let args;
  try {
    args = parseArgs({ args: argv, options: OPTIONS, strict: true }).values;
  } catch (error) {
    throw new InputError(error.message);
  }
  if (args.help) return { help: true };
  for (const name of ['rpc-url', 'tx', 'contract', 'artifact', 'tree', 'founder']) {
    if (!args[name]) throw new InputError(`--${name} is required`);
  }
  if (!isBytes32(args.tx)) throw new InputError('--tx must be a 32-byte 0x hash');
  for (const name of ['contract', 'factory', 'creator', 'deployer']) {
    if (args[name] !== undefined && !isAddress(args[name])) throw new InputError(`--${name} must be a 20-byte 0x address`);
  }
  if (Boolean(args.factory) !== Boolean(args.creation)) throw new InputError('--factory and --creation go together');
  if (args.creator && !args.factory) throw new InputError('--creator needs --factory');
  if (Boolean(args.site) !== Boolean(args.out)) throw new InputError('--site and --out go together');
  const confirmations = args.confirmations ?? '12';
  if (!/^[1-9]\d{0,5}$/.test(confirmations)) throw new InputError('--confirmations must be a positive integer');
  let rpcUrl;
  try {
    rpcUrl = checkRpcUrl(args['rpc-url']);
  } catch (error) {
    throw new InputError(error.message);
  }
  const founder = parseFounder(args.founder);
  if (founder === lower(args.contract)) throw new InputError('--founder cannot be the collection');
  const request = {
    founder,
    contract: lower(args.contract),
    transactionHash: lower(args.tx),
    artifact: parseArtifact(readJson('artifact', args.artifact)),
    tree: parseTree(readJson('tree', args.tree), SEPOLIA.chainId),
    factory: lower(args.factory),
    creator: lower(args.creator),
    deployer: lower(args.deployer),
    creation: args.creation ? parseCreation(readJson('creation', args.creation)) : undefined,
    confirmations: Number(confirmations),
  };
  if (args.site) checkPackagePaths(args.site, args.out);
  return { rpcUrl, request, site: args.site, out: args.out };
}

/** `makeRpc` exists for the offline tests; the command line always uses the HTTPS client. */
export async function main(argv, { makeRpc = createRpc, log = console.log, warn = console.error } = {}) {
  try {
    const { help, rpcUrl, request, site, out } = parseInputs(argv);
    if (help) {
      log(USAGE);
      return 0;
    }
    const result = await verifyDeployment(makeRpc(rpcUrl), request);
    const { contract, blockNumber } = result.deployment;
    log(`Verified ${result.evidence.checks.length} checks for ${contract} at block ${blockNumber}.`);
    log(JSON.stringify(result.deployment, null, 2));
    if (out) {
      writeRelease({ site, out, tree: request.tree, ...result });
      log(`Release written to ${out}`);
    } else {
      log('Nothing written (no --site and --out).');
    }
    return 0;
  } catch (error) {
    if (error instanceof InputError) {
      warn(`Input error: ${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (error instanceof VerificationError) {
      for (const c of error.checks.filter((x) => !x.ok)) warn(`FAIL ${c.name}: expected ${c.expected}, got ${c.actual}`);
    }
    warn(`No release written: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
