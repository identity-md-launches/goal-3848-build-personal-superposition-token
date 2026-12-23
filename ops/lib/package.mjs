// Writes a verified release. Everything is staged beside the target and renamed into place at the end.
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { InputError } from './inputs.mjs';

/** Resolve symlinks in the part of a path that exists. */
function realTarget(path) {
  const full = resolve(path);
  return existsSync(full) ? realpathSync(full) : join(realTarget(dirname(full)), basename(full));
}

/** Relative file list of a site; refuses links and special files so the copy is exactly what was reviewed. */
export function listSite(site) {
  if (!existsSync(site) || !lstatSync(site).isDirectory()) throw new InputError('site: not a directory');
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(relative(site, path));
      else throw new InputError(`site: ${relative(site, path)} is not a regular file`);
    }
  };
  walk(site);
  if (!files.includes('index.html')) throw new InputError('site: index.html is missing');
  return files.sort();
}

/** Run before any network read, so a bad path fails at once. */
export function checkPackagePaths(site, out) {
  listSite(site);
  if (existsSync(out)) throw new InputError('out: already exists; choose a new directory');
  if ((realTarget(out) + sep).startsWith(realpathSync(site) + sep)) throw new InputError('out: must be outside the site directory');
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

export function writeRelease({ site, out, tree, receipt, deployment, evidence }) {
  const { checks } = evidence;
  if (!checks?.length || !checks.every((c) => c.ok === true)) throw new Error('package: the evidence holds no complete pass');
  if (receipt?.transactionHash?.toLowerCase() !== deployment.transactionHash) {
    throw new Error('package: the receipt is not of the verified transaction');
  }
  checkPackagePaths(site, out);
  const target = resolve(out);
  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(join(dirname(target), `.${basename(target)}-`));
  try {
    const packaged = join(stage, 'site');
    for (const file of listSite(site)) {
      const to = join(packaged, file);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(site, file), to);
    }
    // Replace, never write through, a placeholder the site may ship under these names.
    const handoff = {
      'proofs.json': { root: tree.root, proofs: tree.proofs },
      'deployment.json': deployment,
      'receipt.json': receipt,
    };
    for (const [name, value] of Object.entries(handoff)) {
      rmSync(join(packaged, name), { force: true });
      writeFileSync(join(packaged, name), json(value));
    }
    const siteSha256 = Object.fromEntries(
      listSite(packaged).map((file) => [
        file.split(sep).join('/'),
        createHash('sha256').update(readFileSync(join(packaged, file))).digest('hex'),
      ]),
    );
    mkdirSync(join(stage, 'evidence'));
    writeFileSync(join(stage, 'evidence', 'receipt.json'), json(receipt));
    writeFileSync(join(stage, 'evidence', 'evidence.json'), json({ ...evidence, siteSha256 }));
    renameSync(stage, target);
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}
