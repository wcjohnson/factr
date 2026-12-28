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
npm run release
```

Publishing requires access to the `factorio-factr` package name on npm and a
clean Git working tree. The release command tests, increments the minor version,
commits `package.json` and `package-lock.json` as `release: <version>`, creates
a tag named `<version>`, and publishes publicly. Publishing runs the CLI tests
again, and packing automatically builds the distributable. The commit and tag
are local; push them separately after a successful publish. If publishing fails,
the commit and tag remain: resolve the error and retry `npm publish --access public`
without running the release command again.

Only compiled output and npm's automatically included package metadata and README
are shipped; source and development tests are excluded.

To install and check the package locally before publishing:

```sh
npm pack
npm install --global ./factorio-factr-0.1.0.tgz
factr --help
```
