#!/usr/bin/env node

const args = process.argv.slice(2);
const unsupportedArg = args.find((arg) => arg !== "--help" && arg !== "-h");

if (unsupportedArg !== undefined) {
  console.error(`Unknown argument: ${unsupportedArg}\nRun factr --help for usage.`);
  process.exitCode = 1;
} else {
  console.log(`factr - Factorio Automated CLI Test Runner

Usage: factr [--help]

Options:
  -h, --help  Show this help message

`);
}
