# factorio-factr

FACTR is the Factorio Automated CLI Test Runner, a CLI tool to run unit tests in a headless Factorio environment using the unit testing features that were added in Factorio 2.1.

## Installing `factr`

Factr is a CLI tool packaged for use with `npx`. Requires Node.js 22.18.0 or newer.

```sh
npx factorio-factr --help
```

## Writing Tests

`factr` reads tests from a specially-structured test directory that you provide as input.

```text
tests/                         Test root. This is what you pass to the CLI.
|-- smoke/                     Underneath the root is one folder for each suite.
|   |-- example/               Each suite has one folder per test.
|   |   |-- test.json          Every test has a *required* `test.json` spec.
|   |   `-- control.lua        Optional; if a test has a `control.lua` it is
|   |                          automatically loaded into a scenario and run.
|   |
|   `-- saved-games/           Another test in the `smoke` suite
|       |-- test.json
|       `-- savegame.zip       Optional save files can be provided to test against.
|
`-- regression/                Another suite
    `-- scenario-test/         Test using a scenario from a mod
        `-- test.json
```

Each test directory **must** contain a `test.json` file:

```jsonc
// test.json
{
  // Optional: if given, runs a scenario or a glob of scenarios from the given mod. All mods containing test scenarios must also be enabled in `mods` below.
  "scenario": "mod-with-scenarios/matching*",
  // Optional: if given, runs a savefile or a glob of savefiles at the given path, measured relative to the location of `test.json`. Only one of `scenario` or `save` may be provided.
  "save": "savegames/save*",
  // Required: list of mods to enable, including base/builtin mods. The default is an empty mod list, so any mods not specified here will not be enabled.
  "mods": {
    "base": true,
    "my-mod": true,
  },
  // Optional: list of mod settings to apply. Any settings you do not specify will be given their default values.
  "settings": [
    {
      "scope": "startup",
      "name": "my-setting",
      "value": { "type": "bool", "value": true },
    },
  ],
  // Optional: list of Factorio `config.ini` parameters, given as a map from sections to keys to values
  "configIni": {
    "general": {
      "locale": "en",
    },
  },
  // Optional: number of ticks to allow the test to run, passed as `--test-ticks`
  "ticks": 600,
  // Optional: passed as `--test-arg`
  "arg": "example",
}
```

A test directory _may_ contain a `control.lua` file. If it does, this file will be copied into a dummy scenario which will be used as the test scenario. (This causes the `scenario` and `save` fields of `test.json` to be ignored.)

## Running tests

```sh
npx factorio-factr --tests-path ./tests
```

`factr` will accumulate all the tests on the given path (which must be structured as above) and run them using a Factorio binary detected by searching common install paths.

If `factr` does not automatically find your Factorio binary, you can tell it where to look:

```sh
npx factorio-factr --factorio-path /games/factorio/factorio.exe --tests-path ./tests
```

If you don't want to run all the tests, you may run suites or individual tests by giving a `--test-filter`:

```sh
# Run one test
npx factorio-factr --tests-path ./tests --test-filter suite/test
# Run one suite
npx factorio-factr --tests-path ./tests --test-filter suite
# Run anything matching a glob
npx factorio-factr --tests-path ./tests --test-filter suiteglob*/testglob*
```

By default, `factr` will launch at most 2 Factorio instances at a time; you can change the concurrency with `--jobs`:

```sh
# Run up to 4 Factorio instances in parallel
npx factorio-factr --tests-path ./tests --jobs 4
```

`--factorio-path` names the Factorio executable; when omitted, FACTR searches
common installations. `--tests-filter` selects suite names and, optionally,
test names using glob patterns. Results use the `tap-arc` spec-like reporter;
the process exits nonzero if a test or the runner fails. Tests run concurrently, with at
most two Factorio processes by default. Set `--jobs` to a positive integer or
`cores` to use the number of available CPU cores. The runner produces TAP
and the CLI formats that stream in-process without starting a separate test runner.

For example, a `test.json` specification:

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
