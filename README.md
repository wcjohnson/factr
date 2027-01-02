# factorio-factr

`factr` -- the Factorio Automated CLI Test Runner -- is a tool to run unit tests for Factorio mods using the headless Factorio testing environment.

## Using `factr`

`factr` is a CLI tool packaged for use with `npx`. Requires Node.js 22.18.0 or newer.

```sh
npx factorio-factr --help
```

Paste the following into your coding agent to teach it to use `factr`:

```
Learn the skill obtained from running `npx factorio-factr --agent-skill`
```

## Writing Tests

A unit test in `factr` is one headless run of the Factorio binary. Factorio's headless testing protocol is used to decide whether each test passes or fails. Your test code must reach a `script.finish_test(true)` line in order to pass. A `script.finish_test(false)` or any other error, crash, or abnormal termination of the Factorio process will cause your test to fail.

`factr` learns about the tests you want to run by reading from a specially-structured tests directory that you provide as input:

```text
tests/                         Tests root. This is what you pass to the CLI.
|-- smoke/                     Underneath the root is one folder for each suite.
|   |-- example/               Each suite has one folder per test.
|   |   |-- test.json          Every test has a *required* `test.json` spec.
|   |   |-- hooks.mjs          Optional Node.js before/after hooks.
|   |   `-- control.lua        Optional; if a test has a `control.lua` it is
|   |                          automatically loaded into a scenario and run.
|   |
|   `-- saved-games/           Another test in the `smoke` suite
|       |-- test.json
|       `-- savegame.zip       Optional save files can be provided to test against.
|
`-- regression/                Another suite
    `-- scenario-test/         A test in the other suite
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
  // Optional: number of ticks to simulate (Factorio `--test-ticks`)
  "ticks": 600,
  // Optional: Factorio `--test-arg`
  "arg": "example",
  // Optional: combined stdout/stderr capture limit in bytes (default 16 MiB).
  "maxOutputBytes": 16777216,
}
```

A test directory _may_ contain a `control.lua` file. If it does, this file will be copied into a dummy scenario which will be used as the test's primary scenario. This allows "quick and dirty" single-Lua-file tests to be created easily. If a `control.lua` is given, the `save` and `scenario` parameters in `test.json` must be omitted.

A test directory _may_ contain a `hooks.mjs` file. If it does, before and after hooks exported from this file will be run. (See below.)

## Running tests

```sh
npx factorio-factr --tests-path ./tests
```

`factr` will accumulate all the tests on the given path (which must be structured as described above) and run them. If `factr` does not automatically find your Factorio binary, you can tell it where to look:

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
runtime. If the timeout expires, Factorio will be killed and the test is
treated as if Factorio had crashed. The default timeout is unlimited.

```sh
npx factorio-factr --tests-path ./tests --timeout 60000
```

## Output

By default, `factr` outputs a terminal-friendly `spec` output. `factr` can also output TAP. To stream TAP to
stdout, use `--output tap`:

```sh
npx factorio-factr --tests-path ./tests --output tap
```

The `factr` process will exit with code 0 if all tests pass, and nonzero if any test fails or if the runner fails. Runner errors are written to stderr.

## Testing Details

### Isolation

Each test is run in an isolated cleanroom instance of Factorio with its own configuration, modlist, and userdata directories. Your base Factorio data, configuration, and modlists are never modified by `factr`.

Cleanrooms are completely blank -- they _do not_ inherit any of your settings, blueprints, mods, et cetera. Any settings you want to see inside the clean room must be given in the `test.json`.

Any mods you want to be available in the cleanroom must be given in the `mods` field of `tests.json`. This will cause the test runner to install these mods. Mods are installed into the cleanroom by symlinking them from your base Factorio `mods` dir. Any mod you wish to use in testing must be available there.

### Globbing

Globbing over scenarios or saves creates multiple tests, one for each object matching the glob. Basic tests and single-save matches are named `<suite>/<test>`. Scenarios are named `<suite>/<test>/<scenarioMod>/<scenarioName>`. When multiple saves match, each is named `<suite>/<test>/<saveFilename>` using the basename; saves in different directories with the same filename have the same test name.

### Test Configuration

`ticks` and `arg` fields in `test.json` map to
Factorio's `--test-ticks` and `--test-arg`; without a tick limit, a test must
end itself. Reaching the tick limit counts as a pass.

Each test captures at most 16 MiB of stdout and stderr combined. An optional `maxOutputBytes` in that test's `test.json` changes the cap. Exceeding the cap forcibly terminates Factorio and fails the run, preserving output up to the limit.

## Node.js hooks

An optional `hooks.mjs` in a test directory can export functions named `before` and/or `after`.
These will be treated as hooks to be run in the Node.js runtime before or after each test.

### Before hooks

```js
// hooks.mjs
export async function before(ctx) {
  // Copy files from the test dir into the cleanroom's data dir
  await ctx.copyFileToDataDir(
    'blueprint-storage-2.dat',
    'blueprint-storage-2.dat',
  );
}
```

This hook will run before the corresponding test, and can be used to perform setup on the cleanroom before the test runs.

### After hooks

```js
// hooks.mjs
export async function after(ctx) {
  // Find out which test ran and whether it passed
  const name = ctx.result.name;
  const ran = ctx.result.ran;
  const passed = ctx.result.passed;
  // Read Factorio's log file for the test run.
  const log = await ctx.readLog();
  // Read the captured stdout of Factorio for the test run.
  const out = await ctx.readStdout();
  // Read a file from the `script-output` directory
  const script_out = await ctx.readScriptOutput('lua-test-output.txt');

  if (iDontLike(log)) {
    // Make the test fail, regardless of the Factorio output.
    return { passed: false };
  }
  if (iLike(out)) {
    // Make the test pass, regardless of Factorio output.
    return { passed: true };
  }
  // Retain the pass/fail result of the unhooked test.
  return undefined;

  // An `after` hook can also return multiple results, in which case the
  // runner will generate multiple test outputs. The pass/fail result of
  // the current test will be ignored in lieu of the replacements.
  // This can be used to implement "sub-tests".
  return {
    replaceWith: [
      { name: `${name}/subtest1`, ran: true, passed: true },
      { name: `${name}/subtest2`, ran: true, passed: false },
    ],
  };

  // A special case for FUnit integration: the test can replace its results
  // with all collected FUnit results from the script output dir.
  return {
    replaceWith: await ctx.readFUnitReports(),
  };
}
```

This hook will run after the corresponding test. It has access to the cleanroom before it is torn down and can retrieve and examine various Factorio output artifacts. It can change the pass/fail result of the test, as well as replace the test with a custom series of outputs.

### Hook Details

Hooks receive a context object. Documented use cases for these objects are given in the example code above and follow semver. It is possible to access most testing internals through these objects (see the code), however, using internal context methods not documented above is considered unstable regardless of semver.

Hooks **must not** write to stdout so that TAP output on stdout stays valid.

## Other Use Cases

### FUnit Integration

`factr` deals with individual runs of the Factorio binary as units; we recommend the mod [FUnit](https://mods.factorio.com/mod/funit) as a companion test framework running inside Factorio itself. `factr` contains special support for this use case.

Configure your FUnit tests to write reports:

```lua
-- `control.lua` alongside your FUnit tests:
test_runner.report("report-name")
```

Add an `after` hook to your `factr` test:

```js
// hooks.mjs
export async function after(ctx) {
  return ctx.toFUnitTests();
}
```

`factr` will then report each FUnit test result as an individual test output.

### Node API

`factr` can be invoked via api:

```js
import { factr } from 'factorio-factr';
import { pipeline } from 'node:stream/promises';

const controller = new AbortController();
const { tap } = factr({
  testsPath: './tests',
  testsFilter: 'smoke*/load*', // optional
  factorioPath: '/path/to/factorio', // optional; detected when omitted
  jobs: 2, // optional; positive integer or 'cores', defaults to 2
  timeout: 60000, // optional; ms, defaults to unlimited
  signal: controller.signal, // optional; abort to cancel this run
});

await pipeline(tap, process.stdout, { end: false });
```

`tap` is a Node `Readable` stream of raw TAP.
