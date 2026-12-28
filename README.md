# factorio-factr

FACTR is the Factorio Automated CLI Test Runner.

A TypeScript + Node.js CLI skeleton for a future Factorio test runner. No tests
are run against Factorio yet.

## Install

Requires Node.js 22.18.0 or newer. Once published to npm:

```sh
npm install --global factorio-factr
factr --help
```

Running `factr` without arguments also displays help. Unsupported arguments exit
with status 1.

## Develop

```sh
npm ci
npm run dev -- --help
npm run typecheck
npm test
```

`npm run build` compiles the CLI to `dist/cli.js`. `npm start -- --help` runs the
compiled CLI.

## Package and publish

```sh
npm pack --dry-run
npm login
npm publish --access public
```

Publishing requires access to the `factorio-factr` package name on npm. Publishing
runs the CLI tests, and packing automatically builds the distributable.
Only compiled output and npm's automatically included package metadata and README
are shipped; source and development tests are excluded.

To install and check the package locally before publishing:

```sh
npm pack
npm install --global ./factorio-factr-0.1.0.tgz
factr --help
```
