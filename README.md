# factorio-factr

FACTR is the Factorio Automated CLI Test Runner, a CLI tool to run unit tests in a headless Factorio environment using the unit testing features that were added in Factorio 2.1.

## Using `factr`

Factr is a CLI tool packaged for use with `npx`. Requires Node.js 22.18.0 or newer.

```sh
npx factorio-factr --help
```

Type the following into your coding agent to teach it to use `factr`:

```
Learn the skill from running `npx factorio-factr --agent-skill`
```

## Writing Tests

A test in `factr` is one run of the Factorio binary using the headless testing command-line args. Factorio's headless testing protocol is used to decide whether each test passes or fails. Your test code must reach a `script.finish_test(true)` line in order to pass. A `script.finish_test(false)` or any other error, crash, or abnormal termination of the Factorio process will cause your test to fail.

`factr` learns about the tests you want to run by reading from a specially-structured test directory that you provide as input:

```text
tests/                         Test root. This is what you pass to the CLI.
|-- smoke/                     Underneath the root is one folder for each suite.
|   |-- example/               Each suite has one folder per test.
|   |   |-- test.json          Every test has a *required* `test.json` spec.
|   |   |-- hooks.mjs          Optional async Node.js before/after hooks.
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
    "mod-with-scenarios": true,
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
  // Optional: combined stdout/stderr capture limit in bytes (default 16 MiB).
  "maxOutputBytes": 16777216,
}
```

A test directory _may_ contain a `control.lua` file. If it does, this file will be copied into a dummy scenario which will be used as the test's primary scenario. (This causes the `scenario` and `save` fields of `test.json` to be ignored.)

A test directory _may_ contain a `hooks.mjs` file. If it does, before and after hooks exported from this file will be run. (See below.)

## Running tests

```sh
npx factorio-factr --tests-path ./tests
```

`factr` will accumulate all the tests on the given path (which must be structured as above) and run them using a Factorio binary detected by searching common install paths.

If `factr` does not automatically find your Factorio binary, you can tell it where to look:

```sh
npx factorio-factr --factorio-path /games/factorio/factorio.exe --tests-path ./tests
```

If you don't want to run all the tests, you may run suites or individual tests by giving a `--test-filter` (also accepted as `--tests-filter`):

```sh
# Run one test
npx factorio-factr --tests-path ./tests --test-filter suite/test
# Run one suite
npx factorio-factr --tests-path ./tests --test-filter suite
# Run anything matching a glob
npx factorio-factr --tests-path ./tests --test-filter "suiteglob*/testglob*"
```

By default, `factr` will launch at most 2 Factorio instances at a time; you can change the concurrency with `--jobs`:

```sh
# Run up to 4 Factorio instances in parallel
npx factorio-factr --tests-path ./tests --jobs 4
# Run as many Factorios as there are cpu cores
npx factorio-factr --tests-path ./tests --jobs cores
```

Use `--timeout <milliseconds>` to limit each Factorio subprocess's wall-clock
runtime (a positive integer, at most 2147483647). If the timeout expires, it is
treated as if Factorio had crashed. The default timeout is unlimited.

```sh
npx factorio-factr --tests-path ./tests --timeout 60000
```

## Output of a Test Run

By default, results use terminal-friendly `spec` output. `factr` can also output TAP. To stream TAP to
stdout, use `--output tap`:

```sh
npx factorio-factr --tests-path ./tests --output tap
```

The `factr` process will exit with code 0 if all tests pass, and nonzero if any test fails or if the runner fails. Runner errors are written to stderr.

## Testing Details

### Isolation

Each test is run in an isolated "clean room" instance of Factorio with its own configuration, modlist, and userdata directories. Base Factorio data and configuration is never modified.

Clean rooms are completely "blank" -- they _do not_ inherit any of your settings, blueprints, mods, et cetera. Any settings you want to see inside the clean room must be given in the `test.json`.

Any mods you want to be available in the clean room must be given in the `mods` field of `tests.json`. Mods are installed into the clean room by symlinking them from your base Factorio install. Therefore any mod you wish to use in testing must be available in your base `mods` folder.

### Test Naming

For the purposes of output, tests are named: their names begin with `<suite>/<test>` where these are taken from the test directory structure.

A test spec that globs over scenarios generates multiple tests; these are named `<suite>/<test>/<scenarioMod>/<scenarioName>` where the scenario fields range over the matched glob.

A test spec that globs over save files generates multiple tests; these are named `<suite>/<test>/<savePath>` where savePath ranges over the matched glob.

### Test Configuration

`ticks` and `arg` fields in `test.json` map to
Factorio's `--test-ticks` and `--test-arg`; without a tick limit, a test must
end itself. Reaching the tick limit counts as a pass unless the script already
failed.

Each test captures at most 16 MiB of stdout and stderr combined. An optional `maxOutputBytes` in that test's `test.json` changes the cap. Exceeding the cap forcibly terminates Factorio and fails the run, preserving output up to the limit.

## Node.js hooks

An optional `hooks.mjs` in a test directory can export `before` and/or `after`.
Hooks are run once per test.

Hook arguments are `BeforeHookContext` and `AfterHookContext` instances,
exported by `factorio-factr`, with the fields below.
Typed hooks must return `Promise<BeforeHookResult>` (`void`) or
`Promise<AfterHookResult>` (`{ passed: boolean }`), respectively.

- `before({ test, cleanroom })` runs after the cleanroom is fully configured,
  immediately before Factorio starts. It can create fixtures or other required data.
- `after({ test, cleanroom, result })` runs before cleanroom teardown, even if
  preparation, `before`, or Factorio failed (provided cleanroom setup succeeded).
  It can inspect generated files and decide the result.
- `test` contains `path`, `name`, `suite`, `spec`, and the resolved `save`,
  `scenario_mod`/`scenario`, or `control_lua`.
- `cleanroom.factorio` exposes `write_data_path`, `mods_dir.path`,
  `config_ini.path`, and the existing configuration/mod helpers. Changes to
  in-memory configuration, mod lists, or settings must be saved by the hook.
- `result.passed` is the outcome before `after`. `result.ran` indicates whether
  Factorio successfully launched, regardless of its exit status or termination;
  it is false for preparation, `before`, and launch failures.
  `result.timedOut` is true only when the subprocess exceeded its wall-clock
  timeout; it is false for other failures and normal completion.
  `result.outputLimitExceeded` identifies a capture-limit failure and is false
  otherwise.
  `result.stdout` contains captured Factorio stdout as a string on success or
  process failure. It is prepared only when an after hook exists; no raw process
  output object is provided.
  `result.error` is the original thrown error on failure, with `stdout`, `stderr`,
  `exitCode`, `signal`, `timedOut`, and `outputLimitExceeded` diagnostics for
  process failures.
- `await context.readLog()` reads the run's `factorio-current.log` from the
  cleanroom write directory as UTF-8. Call it in `after`, before teardown removes
  the cleanroom. Read errors reject the promise.

Returning nothing from `after` preserves the outcome. Returning `{ passed: false }`
fails the run; `{ passed: true }` can accept an otherwise failing Factorio run.
Overrides cannot hide preparation, hook, or teardown errors. Throwing/rejecting
from either hook fails the test; multiple failures retain their diagnostics.
Invalid hook exports, import errors, and invalid `after` return values also fail.

Hooks use ES module syntax. The `.mjs` extension requires no `package.json` and
works even inside a CommonJS package.
The Lua test must write `script-output/result.json` with a boolean `passed` field:

```js
// hooks.mjs
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function before({ cleanroom }) {
  await mkdir(join(cleanroom.factorio.write_data_path, 'script-output'), {
    recursive: true,
  });
}

export async function after({ cleanroom }) {
  const report = JSON.parse(
    await readFile(
      join(cleanroom.factorio.write_data_path, 'script-output', 'result.json'),
      'utf8',
    ),
  );
  return { passed: report.passed === true };
}
```

Hooks must not write to stdout so that TAP output on stdout stays valid. Cleanrooms are removed after hooks,
including on failure; copy out any artifacts you need to retain.

## Node API

`factr` can be called by other Node modules via api:

```js
import { factr } from 'factorio-factr';
import { pipeline } from 'node:stream/promises';

const controller = new AbortController();
const { tap } = factr({
  testsPath: './tests',
  testsFilter: 'smoke*/load*', // optional
  factorioPath: '/path/to/factorio', // optional; detected when omitted
  jobs: 2, // optional; positive integer or 'cores', defaults to 2
  timeout: 60000, // optional; per-test milliseconds, defaults to unlimited
  signal: controller.signal, // optional; abort to cancel this run
});

await pipeline(tap, process.stdout, { end: false });
```

`tap` is a Node `Readable` stream of raw TAP. Test failures produce `not ok` results; use a
TAP consumer to determine whether the run passed. Invalid options throw
synchronously; discovery and other
runner errors fail the stream.
