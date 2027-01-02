import type { ModSetting } from './factorio/mod-settings.ts';
import type { ConfigIniValue } from './factorio/config-ini.ts';

import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { inspect } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Ajv, type ValidateFunction } from 'ajv';
import type { FactorioInstanceModded } from './factorio/factorio-instance.ts';
import { Cleanroom } from './cleanroom.ts';
import { builtin_mods } from './factorio/mod-list.ts';
import schema from './test.schema.json' with { type: 'json' };
import { allSettledOrThrow } from './util/async.ts';
import type { TestResult } from './result.ts';
import {
  BeforeHookContext,
  AfterHookContext,
  type AfterHookModifiedResult,
  type TestHooks,
} from './hooks.ts';

const ajv = new Ajv({ allErrors: true });
let validateSpec: ValidateFunction<TestSpec> | undefined;

function tapName(name: string): string {
  return name
    .replaceAll('#', '\\#')
    .replaceAll('Bail out!', 'Bail out\\!')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n');
}

function stdoutString(stdout: unknown): string {
  return stdout instanceof Uint8Array
    ? Buffer.from(stdout).toString('utf8')
    : String(stdout);
}

/** Definition of the `test.json` format. */
export interface TestSpec {
  /** Scenario(s) to test, in the format `<modname>/<scenario_glob>`. The glob will be expanded only across the scenarios in the given mod. */
  scenario?: string;

  /** Save(s) to test, as a path glob. */
  save?: string;

  /** Number of ticks to run the test for. */
  ticks?: number;

  /** Factorio `test-arg` */
  arg?: string;

  /** Combined stdout/stderr capture limit in bytes. Defaults to 16 MiB. */
  maxOutputBytes?: number;

  /** Mods to enable, as a map from mod name to either `true` or a version string. */
  mods?: { [modname: string]: string | boolean };

  /** Mod settings to apply, as a list of ModSetting objects. */
  settings?: ModSetting[];

  /** Config.ini settings to apply, as a map from section name to key-value pairs. */
  configIni?: { [section: string]: { [key: string]: ConfigIniValue } };
}

async function loadHooks(testPath: string): Promise<TestHooks> {
  const hooksPath = path.resolve(testPath, 'hooks.mjs');
  try {
    if (!(await fsp.stat(hooksPath)).isFile()) {
      throw new Error(`Not a file: ${hooksPath}`);
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return {};
    throw error;
  }
  const hooks: TestHooks = await import(pathToFileURL(hooksPath).href);
  for (const name of ['before', 'after'] as const) {
    if (hooks[name] !== undefined && typeof hooks[name] !== 'function') {
      throw new TypeError(`${hooksPath}: ${name} must be a function`);
    }
  }
  return hooks;
}

/** Generate a TAP YAML error body for a failed test result. */
function generateErrorOutput(result: TestResult) {
  return `  stack: ${JSON.stringify(inspect(result.error, { depth: 6 }))}\n`;
}

interface TapOutput {
  name: string;
  passed: boolean;
  diagnostic?: string;
}

function validateReplacements(
  replacements: unknown,
  name: string,
): asserts replacements is TestResult[] {
  const ancestors = new Set<object>();
  const validate = (values: unknown, parentName: string) => {
    if (!Array.isArray(values) || values.length === 0) {
      throw new Error(
        `Test result replacement must be a non-empty array: ${parentName}`,
      );
    }
    const entries: unknown[] = values;
    for (const value of entries) {
      if (
        typeof value !== 'object' ||
        value === null ||
        !('name' in value) ||
        typeof value.name !== 'string' ||
        !('passed' in value) ||
        typeof value.passed !== 'boolean' ||
        !('ran' in value) ||
        typeof value.ran !== 'boolean' ||
        ('timedOut' in value && typeof value.timedOut !== 'boolean') ||
        ('outputLimitExceeded' in value &&
          typeof value.outputLimitExceeded !== 'boolean') ||
        ('stdout' in value &&
          value.stdout !== undefined &&
          typeof value.stdout !== 'string') ||
        ('stderr' in value &&
          value.stderr !== undefined &&
          typeof value.stderr !== 'string')
      ) {
        throw new TypeError(`Invalid replacement test result: ${parentName}`);
      }
      if (ancestors.has(value)) {
        throw new Error(`Circular test result replacement: ${value.name}`);
      }
      ancestors.add(value);
      if ('replaceWith' in value && value.replaceWith !== undefined) {
        validate(value.replaceWith, value.name);
      }
      ancestors.delete(value);
    }
  };
  validate(replacements, name);
}

function validateAfterHookResult(
  value: unknown,
  hooksPath: string,
  name: string,
): asserts value is AfterHookModifiedResult {
  if (
    typeof value !== 'object' ||
    value === null ||
    (!('passed' in value) && !('replaceWith' in value)) ||
    ('passed' in value && typeof value.passed !== 'boolean')
  ) {
    throw new TypeError(
      `${hooksPath}: after must return { passed: boolean, replaceWith?: TestResult[] }, { replaceWith: TestResult[] }, or undefined`,
    );
  }
  if ('replaceWith' in value) validateReplacements(value.replaceWith, name);
}

function generateTapOutputs(testResult: TestResult): TapOutput[] {
  const outputs: TapOutput[] = [];
  if (testResult.replaceWith !== undefined) {
    validateReplacements(testResult.replaceWith, testResult.name);
  }
  const add = (result: TestResult) => {
    if (result.replaceWith !== undefined) {
      for (const replacement of result.replaceWith) add(replacement);
    } else {
      outputs.push({
        name: result.name,
        passed: result.passed,
        ...(!result.passed && {
          diagnostic: generateErrorOutput(result),
        }),
      });
    }
  };
  add(testResult);
  return outputs;
}

function formatTapOutput(output: TapOutput, number: number): string {
  let text = `${output.passed ? 'ok' : 'not ok'} ${number} - ${tapName(output.name)}\n`;
  if (output.diagnostic !== undefined) {
    text += `  ---\n  operator: fail\n${output.diagnostic}  ...\n`;
  }
  // tap-reader waits for the next line before emitting a result without diagnostics.
  return `${text}# tests completed\n`;
}

/**
 * Represents a single run of Factorio with resolved scenario or save parameters.
 *
 * Anatomy of a Test:
 * - <path>/ - Root of the test. The final folder in this path is considered the test name.
 *   - test.json - Test specification. Required; designates this folder as a test.
 *   - control.lua - optional, if given, the test runs in a nonce mod and scenario with this as the scenario control script. Cannot be combined with scenario or save options.
 *   - hooks.mjs - optional before/after hooks, called once per resolved run.
 */
export class Test {
  /** Path to the test directory (where test.json resides) */
  path: string;

  /** Test specification loaded from `test.json` */
  spec: TestSpec;

  /** Name displayed in test results */
  name: string;

  /** Test suite name */
  suite: string;

  /** base_factorio, passed down from the runner */
  base_factorio: FactorioInstanceModded;

  /** Path to the control.lua script, if any */
  control_lua?: string;

  /** Path to the save file, if any */
  save?: string;

  /** Mod in which the scenario resides */
  scenario_mod?: string;

  /** Scenario name within the mod, if any */
  scenario?: string;

  before: TestHooks['before'];
  after: TestHooks['after'];

  constructor(
    test_path: string,
    name: string,
    suite: string,
    spec: TestSpec,
    base_factorio: FactorioInstanceModded,
    before?: TestHooks['before'],
    after?: TestHooks['after'],
  ) {
    this.path = test_path;
    this.spec = spec;
    this.name = name;
    this.suite = suite;
    this.base_factorio = base_factorio;
    this.before = before;
    this.after = after;
  }

  /** Run one test and return its final result after hooks and cleanup. */
  async run(timeout?: number, signal?: AbortSignal): Promise<TestResult> {
    let result: TestResult = {
      name: this.name,
      passed: false,
      ran: false,
      timedOut: false,
      outputLimitExceeded: false,
    };
    let cleanroom: Cleanroom | undefined;
    try {
      signal?.throwIfAborted();
      let args: string[];
      if (this.control_lua) {
        args = ['--test-scenario', ''];
      } else if (this.save && !this.scenario && !this.scenario_mod) {
        args = ['--test-save', this.save];
      } else if (this.scenario_mod && this.scenario && !this.save) {
        args = ['--test-scenario', `${this.scenario_mod}/${this.scenario}`];
      } else {
        throw new Error(
          `Test '${this.name}' has no single resolved scenario or save. You must specify exactly one of control.lua, scenario, or save.`,
        );
      }
      cleanroom = new Cleanroom(this.base_factorio);
      const context = new BeforeHookContext(this, cleanroom);
      await cleanroom.setup();
      let runStarted = false;
      let ran = false;
      try {
        signal?.throwIfAborted();
        const factorio = cleanroom.factorio;
        for (const [section, values] of Object.entries(
          this.spec.configIni ?? {},
        )) {
          for (const [key, value] of Object.entries(values)) {
            if (
              section === 'path' &&
              (key === 'read-data' || key === 'write-data')
            ) {
              throw new Error(`Cannot override cleanroom path setting: ${key}`);
            }
            factorio.config_ini.set(section, key, value);
          }
        }
        await factorio.config_ini.save();

        const mods = { ...this.spec.mods };
        if (
          !this.control_lua &&
          this.scenario_mod &&
          mods[this.scenario_mod] === undefined
        )
          mods[this.scenario_mod] = true;
        for (const [name, version] of Object.entries(mods)) {
          if (version === false) {
            factorio.mod_list.set(name, false);
          } else if (
            !(await cleanroom.installMod(
              name,
              typeof version === 'string' ? version : undefined,
            ))
          ) {
            throw new Error(
              `Could not link mod into cleanroom. Verify that it is available in your Factorio mods directory: ${name}${typeof version === 'string' ? ` ${version}` : ''}`,
            );
          }
        }
        if (this.control_lua) {
          const mod = `factr-test-${randomUUID()}`;
          await factorio.mods_dir.createMod(mod, '1.0.0');
          const scenario = path.join(
            factorio.mods_dir.path,
            mod,
            'scenarios',
            'test',
          );
          await fsp.mkdir(scenario, { recursive: true });
          await fsp.copyFile(
            this.control_lua,
            path.join(scenario, 'control.lua'),
          );
          factorio.mod_list.set(mod, true);
          args = ['--test-scenario', `${mod}/test`];
        }
        for (const setting of this.spec.settings ?? []) {
          const value = setting.value;
          factorio.mod_settings.set(
            setting.scope,
            setting.name,
            value.type === 'none'
              ? undefined
              : value.type === 'int'
                ? { type: 'int', value: BigInt(value.value) }
                : value,
          );
        }
        await allSettledOrThrow([
          factorio.mod_list.save(),
          factorio.mod_settings.save(),
        ]);
        if (this.spec.ticks !== undefined)
          args.push('--test-ticks', String(this.spec.ticks));
        if (this.spec.arg !== undefined) args.push('--test-arg', this.spec.arg);
        signal?.throwIfAborted();
        await this.before?.(context);
        signal?.throwIfAborted();
        runStarted = true;
        const output = await factorio.run(
          args,
          () => {
            ran = true;
          },
          timeout,
          signal,
          this.spec.maxOutputBytes,
        );
        result = {
          ...result,
          passed: true,
          ran: true,
          timedOut: false,
          outputLimitExceeded: false,
        };
        if (this.after) {
          const { stdout } = output;
          if (stdout !== undefined) result.stdout = stdoutString(stdout);
        }
      } catch (error) {
        result = {
          ...result,
          passed: false,
          ran,
          timedOut:
            runStarted &&
            error instanceof Error &&
            'timedOut' in error &&
            error.timedOut === true,
          outputLimitExceeded:
            runStarted &&
            error instanceof Error &&
            'outputLimitExceeded' in error &&
            error.outputLimitExceeded === true,
          error,
        };
        if (
          this.after &&
          runStarted &&
          error instanceof Error &&
          'stdout' in error
        ) {
          const { stdout } = error;
          if (stdout !== undefined) result.stdout = stdoutString(stdout);
        }
      }
      try {
        const override: unknown = await this.after?.(
          new AfterHookContext(this, cleanroom, result),
        );
        if (override !== undefined) {
          validateAfterHookResult(
            override,
            path.join(this.path, 'hooks.mjs'),
            this.name,
          );
          if (runStarted) {
            const passed = override.passed ?? result.passed;
            result = {
              ...result,
              passed,
              error:
                !passed && result.passed
                  ? new Error(`after hook marked test as failed: ${this.name}`)
                  : result.error,
              ...(override.replaceWith !== undefined && {
                replaceWith: override.replaceWith,
              }),
            };
          }
        }
      } catch (error) {
        if (!result.passed) {
          throw new AggregateError(
            [result.error, error],
            'Test failed and after hook also failed',
          );
        }
        throw error;
      }
    } catch (error) {
      result = { ...result, passed: false, error };
    } finally {
      if (cleanroom) {
        try {
          await cleanroom.teardown();
        } catch (error) {
          delete result.replaceWith;
          result = {
            ...result,
            passed: false,
            error: result.passed
              ? error
              : new AggregateError(
                  [result.error, error],
                  'Test failed and cleanroom teardown also failed',
                ),
          };
        }
      }
    }
    return result;
  }
}

/**
 * Represents the entire collection of Tests to be run.
 *
 * A test collection has the following anatomy:
 * - <root>/ - Root of the test suites.
 *   - <suite1> - Test suite folder containing individual tests.
 *     - <test1>/ - Test folder as described in the Test class anatomy.
 *     - <test2>/ - Another test folder.
 *   - <suite2> - Another test suite folder.
 *     - <test3>/ - Test folder within the second suite.
 *     - <test4>/ - Another test folder within the second suite.
 */
export class Tests {
  /** Root path of the test suites. */
  path: string;

  /** List of tests in the collection */
  tests: Test[];

  /** Base Factorio instance passed down from the runner */
  base_factorio: FactorioInstanceModded;

  private collection_errors: { name: string; error: unknown }[] = [];

  constructor(
    path: string,
    tests: Test[],
    base_factorio: FactorioInstanceModded,
  ) {
    this.path = path;
    this.tests = tests;
    this.base_factorio = base_factorio;
  }

  async expand(
    test_path: string,
    name: string,
    suite: string,
    spec: TestSpec,
    control_lua?: string,
  ): Promise<Test[]> {
    if (
      control_lua &&
      (spec.scenario !== undefined || spec.save !== undefined)
    ) {
      throw new Error(
        `Cannot specify scenario or save in ${path.join(test_path, 'test.json')} when control.lua is present`,
      );
    }
    const hooks = await loadHooks(test_path);
    const makeTest = () =>
      new Test(
        test_path,
        `${suite}/${name}`,
        suite,
        spec,
        this.base_factorio,
        hooks.before,
        hooks.after,
      );
    if (control_lua) {
      const test = makeTest();
      test.control_lua = control_lua;
      return [test];
    }

    let tests: Test[];
    if (spec.scenario && !spec.save) {
      const parts = spec.scenario.split('/');
      const [mod, pattern] = parts;
      if (parts.length !== 2 || !mod || !pattern) {
        throw new Error(`Invalid scenario pattern: ${spec.scenario}`);
      }
      if (spec.mods?.[mod] === false) {
        throw new Error(`Scenario mod is disabled: ${mod}`);
      }
      const version = spec.mods?.[mod];
      let names: string[];
      if (Object.hasOwn(builtin_mods, mod)) {
        names = (
          await fsp.readdir(
            path.join(this.base_factorio.read_data_path, mod, 'scenarios'),
            { withFileTypes: true },
          )
        )
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .filter((name) => path.posix.matchesGlob(name, pattern));
      } else {
        const source = await this.base_factorio.mods_dir.has(
          mod,
          typeof version === 'string' ? version : undefined,
        );
        if (!source) throw new Error(`Scenario mod not found: ${mod}`);
        if (source.from === 'zip') {
          if (
            /[*?]|\[[^\]]+\]|\{[^{}]*(?:,|\.\.)[^{}]*\}|[+@!]\([^)]*\)/.test(
              pattern,
            )
          ) {
            throw new Error(
              `Scenario globs are not supported for ZIP mods: ${mod}`,
            );
          }
          names = [pattern];
        } else {
          names = (
            await fsp.readdir(path.join(source.path, 'scenarios'), {
              withFileTypes: true,
            })
          )
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .filter((name) => path.posix.matchesGlob(name, pattern));
        }
      }
      tests = names.sort().map((scenario) => {
        const test = makeTest();
        test.name = `${suite}/${name}/${mod}/${scenario}`;
        test.scenario_mod = mod;
        test.scenario = scenario;
        return test;
      });
    } else if (spec.save && !spec.scenario) {
      const saves: string[] = [];
      for await (const match of fsp.glob(spec.save, { cwd: test_path })) {
        const file = path.resolve(test_path, match);
        if ((await fsp.stat(file)).isFile()) saves.push(file);
      }
      tests = saves
        .sort((a, b) => a.localeCompare(b))
        .map((save) => {
          const test = makeTest();
          test.save = save;
          if (saves.length > 1) test.name += `/${path.basename(save)}`;
          return test;
        });
    } else {
      throw new Error(
        'Specify exactly one of scenario or save, unless control.lua is present',
      );
    }
    if (!tests.length) throw new Error(`No test targets match in ${test_path}`);
    return tests;
  }

  async add(
    test_path: string,
    name: string,
    suite: string,
    spec: TestSpec,
    control_lua?: string,
  ): Promise<void> {
    try {
      this.tests.push(
        ...(await this.expand(test_path, name, suite, spec, control_lua)),
      );
    } catch (error) {
      this.collection_errors.push({ name: `${suite}/${name}`, error });
    }
  }

  async *runAll(
    concurrency = 2,
    timeout?: number,
    signal?: AbortSignal,
  ): AsyncGenerator<string> {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error('Concurrency must be a positive integer');
    }
    const controller = new AbortController();
    const runSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    setMaxListeners(0, runSignal);
    runSignal.throwIfAborted();
    const tasks = [
      ...this.tests.map((test) => ({
        name: test.name,
        run: () => test.run(timeout, runSignal),
      })),
      ...this.collection_errors.map(({ name, error }) => ({
        name,
        run: async (): Promise<TestResult> => ({
          name,
          passed: false,
          ran: false,
          timedOut: false,
          outputLimitExceeded: false,
          error,
        }),
      })),
    ];
    if (!tasks.length) {
      throw new Error(`No tests found in ${this.path} matching the filter`);
    }

    yield 'TAP version 13\n';
    let next = 0;
    let completed = 0;
    async function run(index: number) {
      const task = tasks[index]!;
      try {
        return { index, ...(await task.run()) };
      } catch (error) {
        return {
          index,
          name: task.name,
          passed: false,
          ran: false,
          timedOut: false,
          outputLimitExceeded: false,
          error,
        };
      }
    }

    const running = new Map<number, ReturnType<typeof run>>();
    const start = () => {
      const index = next++;
      running.set(index, run(index));
    };
    try {
      while (!runSignal.aborted && next < Math.min(concurrency, tasks.length)) {
        start();
      }
      while (running.size) {
        const result = await Promise.race(running.values());
        running.delete(result.index);
        if (!runSignal.aborted && next < tasks.length) start();
        for (const output of generateTapOutputs(result)) {
          yield formatTapOutput(output, ++completed);
        }
      }
      runSignal.throwIfAborted();
      yield `1..${completed}\n`;
    } finally {
      controller.abort(new Error('Test run cancelled'));
      await Promise.all(running.values());
    }
  }
}

export async function collectTests(
  base_factorio: FactorioInstanceModded,
  root_path: string,
  suite_glob?: string,
  test_glob?: string,
): Promise<Tests> {
  const tests = new Tests(root_path, [], base_factorio);
  const suites = await fsp.readdir(root_path, { withFileTypes: true });
  for (const suite of suites.sort((a, b) => a.name.localeCompare(b.name))) {
    if (
      !suite.isDirectory() ||
      !path.posix.matchesGlob(suite.name, suite_glob ?? '*')
    )
      continue;
    const suitePath = path.join(root_path, suite.name);
    const entries = await fsp.readdir(suitePath, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (
        !entry.isDirectory() ||
        !path.posix.matchesGlob(entry.name, test_glob ?? '*')
      )
        continue;
      const testPath = path.resolve(suitePath, entry.name);
      const specPath = path.join(testPath, 'test.json');
      let text: string;
      try {
        text = await fsp.readFile(specPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      let spec: unknown;
      try {
        spec = JSON.parse(text);
      } catch (error) {
        throw new Error(`Invalid JSON in ${specPath}`, { cause: error });
      }
      const validate = (validateSpec ??= ajv.compile<TestSpec>(schema));
      if (!validate(spec)) {
        throw new Error(
          `Invalid test specification ${specPath}: ${JSON.stringify(validate.errors)}`,
        );
      }
      const control = path.join(testPath, 'control.lua');
      let control_lua: string | undefined;
      try {
        if ((await fsp.stat(control)).isFile()) control_lua = control;
        else throw new Error(`Not a file: ${control}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await tests.add(testPath, entry.name, suite.name, spec, control_lua);
    }
  }
  return tests;
}
