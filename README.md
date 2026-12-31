# factorio-factr

FACTR is the Factorio Automated CLI Test Runner, a CLI tool to run unit tests in a headless Factorio environment using the testing featuers that were added in Factorio 2.1

## Installing `factr`

Factr is a CLI tool packaged for use with `npx`. Requires Node.js 22.18.0 or newer.

```sh
npx factorio-factr --help
```

## Running tests

```sh
factr --tests-path ./tests
factr --tests-path ./tests --tests-filter 'smoke*/load*' --factorio-path /path/to/factorio.exe
factr --tests-path ./tests --jobs cores
```

`--factorio-path` names the Factorio executable; when omitted, FACTR searches
common installations. `--tests-filter` selects suite names and, optionally,
test names using glob patterns. Results use the `tap-arc` spec-like reporter;
the process exits nonzero if a test or the runner fails. Tests run concurrently, with at
most two Factorio processes by default. Set `--jobs` to a positive integer or
`cores` to use the number of available CPU cores. The runner produces TAP
and the CLI formats that stream in-process without starting a separate test runner.

Each suite is a directory under the test root. Each test is a directory under a
suite containing `test.json`:

```text
tests/
  smoke/
    example/
      test.json
      control.lua
```

For example:

```json
{
  "ticks": 600,
  "arg": "example",
  "mods": { "my-mod": true },
  "settings": [
    {
      "scope": "startup",
      "name": "my-setting",
      "value": { "type": "bool", "value": true }
    }
  ],
  "configIni": { "general": { "locale": "en" } }
}
```

When `control.lua` is present, FACTR runs it in a temporary mod and scenario.
Otherwise specify exactly one of `scenario` (`"mod-name/scenario-glob"`) or
`save` (a file glob relative to the test directory). Each matching scenario or
save is run separately. Scenario globs require a mod folder; for ZIP mods,
specify the exact scenario name. Scenario test results are named
`<suite>/<test>/<scenarioMod>/<scenario>`, even for a single match. Save and
`control.lua` test result names are unchanged. Scenario mods are enabled
automatically; other mods can be enabled with `true` or a version string, or
disabled with `false`.
Built-in mods such as `base` are not explicitly enabled or disabled unless
specified.
Mods are sourced from the selected installation. `ticks` and `arg` map to
Factorio's `--test-ticks` and `--test-arg`; without a tick limit, a test must
end itself. Reaching the tick limit counts as a pass unless the script already
failed. `configIni` cannot override the cleanroom's read and write paths.

## Node API

```js
import { factr } from 'factorio-factr';
import { pipeline } from 'node:stream/promises';

const { tap } = factr({
  testsPath: './tests',
  testsFilter: 'smoke*/load*', // optional
  factorioPath: '/path/to/factorio', // optional; detected when omitted
  jobs: 2, // optional; positive integer or 'cores', defaults to 2
});

await pipeline(tap, process.stdout, { end: false });
```

`factr(options)` returns `{ tap }`, where `tap` is a Node readable stream of raw
TAP, with no terminal formatting or changes to the caller's exit status. Runs
start when the stream is consumed. Test failures produce `not ok` results; use a
TAP consumer to determine whether the run passed. Invalid options throw
synchronously; discovery and other
runner errors fail the stream. TypeScript definitions export `FactrOptions`.

## Local Development

```sh
npm ci
npm run dev -- --help
npm run typecheck
npm test
```

`npm run build` compiles the CLI to `dist/cli.js`. `npm start -- --help` runs the
compiled CLI.
