#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { generateTree } from './tree.mjs';

if (process.argv.length !== 4) {
  console.error('Usage: node tools/tree/generate.mjs INPUT OUTPUT');
  process.exitCode = 2;
} else {
  try {
    const input = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const bundle = generateTree(input);
    await writeFile(process.argv[3], `${JSON.stringify(bundle, null, 2)}\n`);
  } catch (error) {
    console.error(`Tree generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
