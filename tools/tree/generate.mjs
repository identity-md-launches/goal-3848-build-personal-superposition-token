#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { generateTree, generateGroups } from './tree.mjs';

const USAGE = 'Usage: node tools/tree/generate.mjs INPUT OUTPUT\n' +
  '   or: node tools/tree/generate.mjs --individuals LIST --organisations LIST --out FILE [--allow-shared]';

function parseGroupArgs(argv) {
  const options = { allowShared: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--individuals') options.individuals = argv[++i];
    else if (arg === '--organisations') options.organisations = argv[++i];
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--allow-shared') options.allowShared = true;
    else return null;
  }
  if (!options.individuals || !options.organisations || !options.out) return null;
  return options;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 2 && !argv[0].startsWith('--')) {
    const input = JSON.parse(await readFile(argv[0], 'utf8'));
    const bundle = generateTree(input);
    await writeFile(argv[1], `${JSON.stringify(bundle, null, 2)}\n`);
    return;
  }

  const options = parseGroupArgs(argv);
  if (!options) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const individuals = JSON.parse(await readFile(options.individuals, 'utf8'));
  const organisations = JSON.parse(await readFile(options.organisations, 'utf8'));
  const bundle = generateGroups(individuals, organisations, { allowShared: options.allowShared });
  await writeFile(options.out, `${JSON.stringify(bundle, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  console.error(`Tree generation failed: ${error.message}`);
  process.exitCode = 1;
}
