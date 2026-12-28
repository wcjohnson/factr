# factorio-factr

FACTR is the Factorio Automated CLI Test Runner, a CLI tool to run unit tests in a headless Factorio environment using the testing featuers that were added in Factorio 2.1

## Install

Requires Node.js 22.18.0 or newer. 

```sh
npx factorio-factr --help
```
`npx` may prompt for permission to download the package.

Or install globally with:

```sh
npm install --global factorio-factr
factr --help
```

Running `factr` without arguments also displays help.

## Local Development

```sh
npm ci
npm run dev -- --help
npm run typecheck
npm test
```

`npm run build` compiles the CLI to `dist/cli.js`. `npm start -- --help` runs the
compiled CLI.

