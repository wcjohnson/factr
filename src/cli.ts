#!/usr/bin/env node

const args = process.argv.slice(2);
const unsupportedArg = args.find((arg) => arg !== "--help" && arg !== "-h");

if (unsupportedArg !== undefined) {
  console.error(`Unknown argument: ${unsupportedArg}\nRun factr --help for usage.`);
  process.exitCode = 1;
} else {
  console.log(`factr - Factorio test runner

Usage: factr [--help]

Options:
  -h, --help  Show this help message

This is a project skeleton. Test-running functionality is not implemented yet.`);
}
