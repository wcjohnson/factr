import type { ModSetting } from './factorio/mod-settings.ts';
import type { ConfigIniValue } from './factorio/config-ini.ts';

import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { inspect } from 'node:util';
import { Ajv, type ValidateFunction } from 'ajv';
import tapArc from 'tap-arc/src/tap-arc.js';
import {
  createFactorioInstance,
  createModdedFactorioInstance,
  type FactorioInstanceModded,
} from './factorio/factorio-instance.ts';
import { Cleanroom } from './cleanroom.ts';
import { builtin_mods } from './factorio/mod-list.ts';
import schema from './test.schema.json' with { type: 'json' };

const ajv = new Ajv({ allErrors: true });
let validateSpec: ValidateFunction<TestSpec> | undefined;

function specReporter() {
  const input = new PassThrough();
  const reader = tapArc(input, process.stdout, {
    color: Boolean(process.stdout.isTTY),
    showDiff: true,
    verbose: true,
  });
  let parsedCount: number | undefined;
  reader.once('done', ({ summary }: { summary: { total: number } }) => {
    parsedCount = summary.total;
  });
  const finished = new Promise<{ ok: boolean }>((resolve, reject) => {
    reader.once('end', resolve);
    reader.once('error', reject);
    input.once('error', reject);
  });
  return {
    write(line: string) {
      input.write(`${line}\n`);
    },
    async end(expectedCount: number, expectedSuccess: boolean) {
      input.end();
      const result = await finished;
      if (parsedCount !== expectedCount || result.ok !== expectedSuccess) {
        throw new Error('TAP reporter did not parse the expected test results');
      }
    },
  };
}

const reporters = { spec: specReporter };

function tapName(name: string): string {
  return name.replaceAll('#', '\\#')
    .replaceAll('Bail out!', 'Bail out\\!')
    .replaceAll('\r', '\\r').replaceAll('\n', '\\n');
}

interface TestTarget {
  option: string;
  value: string;
  mod?: string;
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

  /** Mods to enable, as a map from mod name to either `true` or a version string. */
  mods?: { [modname: string]: string | boolean };

  /** Mod settings to apply, as a list of ModSetting objects. */
  settings?: ModSetting[];

  /** Config.ini settings to apply, as a map from section name to key-value pairs. */
  configIni?: { [section: string]: { [key: string]: ConfigIniValue } };
}

/**
 * Represents a single test.
 *
 * Anatomy of a Test:
 * - <path>/ - Root of the test. The final folder in this path is considered the test name.
 *   - test.json - Test specification. Required; designates this folder as a test.
 *   - control.lua - optional, if given, the test runs in a nonce mod and scenario with this as the scenario control script. Overrides scenario and save options.
 */
export class Test {
  /** Path to the test directory (where test.json resides) */
  path: string;

  /** Test specification loaded from `test.json` */
  spec: TestSpec;

  /** Name of the test */
  name: string;

  /** Test suite name */
  suite: string;

  /** base_factorio, passed down from the runner */
  base_factorio: FactorioInstanceModded;

  /** Path to the control.lua script, if any */
  control_lua?: string;

  constructor(
    test_path: string,
    name: string,
    suite: string,
    spec: TestSpec,
    base_factorio: FactorioInstanceModded,
  ) {
    this.path = test_path;
    this.spec = spec;
    this.name = name;
    this.suite = suite;
    this.base_factorio = base_factorio;
  }

  async targets(): Promise<TestTarget[]> {
    let targets: TestTarget[];
    if (this.control_lua) {
      targets = [{ option: '--test-scenario', value: '' }];
    } else if (this.spec.scenario && !this.spec.save) {
      const parts = this.spec.scenario.split('/');
      const [mod, pattern] = parts;
      if (parts.length !== 2 || !mod || !pattern) {
        throw new Error(`Invalid scenario pattern: ${this.spec.scenario}`);
      }
      if (this.spec.mods?.[mod] === false) {
        throw new Error(`Scenario mod is disabled: ${mod}`);
      }
      const version = this.spec.mods?.[mod];
      let names: string[];
      if (Object.hasOwn(builtin_mods, mod)) {
        const scenarios = path.join(
          this.base_factorio.read_data_path,
          mod,
          'scenarios',
        );
        names = (await fsp.readdir(scenarios, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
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
          return [
            { option: '--test-scenario', value: `${mod}/${pattern}`, mod },
          ];
        }
        names = (
          await fsp.readdir(path.join(source.path, 'scenarios'), {
            withFileTypes: true,
          })
        )
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      }
      targets = names
        .filter((name) => path.posix.matchesGlob(name, pattern))
        .sort()
        .map((name) => ({
          option: '--test-scenario',
          value: `${mod}/${name}`,
          mod,
        }));
    } else if (this.spec.save && !this.spec.scenario) {
      targets = [];
      for await (const match of fsp.glob(this.spec.save, { cwd: this.path })) {
        const file = path.resolve(this.path, match);
        if ((await fsp.stat(file)).isFile())
          targets.push({ option: '--test-save', value: file });
      }
      targets.sort((a, b) => a.value.localeCompare(b.value));
    } else {
      throw new Error(
        'Specify exactly one of scenario or save, unless control.lua is present',
      );
    }
    if (!targets.length)
      throw new Error(`No test targets match in ${this.path}`);

    return targets;
  }

  /** Run one resolved target. Use Tests.runAll to schedule multiple targets. */
  async run(target: TestTarget) {
    if (!target) {
      throw new Error('A resolved test target is required; use Tests.runAll to run multiple targets');
    }
    const cleanroom = new Cleanroom(this.base_factorio);
    let failed = false;
    let testError: unknown;
    try {
      await cleanroom.setup();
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
      if (target.mod && mods[target.mod] === undefined) mods[target.mod] = true;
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
            `Mod not found: ${name}${typeof version === 'string' ? ` ${version}` : ''}`,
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
        target.value = `${mod}/test`;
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
      await factorio.mod_list.save();
      await factorio.mod_settings.save();
      const args = [target.option, target.value];
      if (this.spec.ticks !== undefined)
        args.push('--test-ticks', String(this.spec.ticks));
      if (this.spec.arg !== undefined) args.push('--test-arg', this.spec.arg);
      await factorio.run(args);
    } catch (error) {
      failed = true;
      testError = error;
      throw error;
    } finally {
      try {
        await cleanroom.teardown();
      } catch (error) {
        if (failed) {
          throw new AggregateError(
            [testError, error],
            'Test failed and cleanroom teardown also failed',
          );
        }
        throw error;
      }
    }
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

  constructor(
    path: string,
    tests: Test[],
    base_factorio: FactorioInstanceModded,
  ) {
    this.path = path;
    this.tests = tests;
    this.base_factorio = base_factorio;
  }

  async runAll(
    concurrency = 2,
    format: keyof typeof reporters = 'spec',
  ): Promise<boolean> {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error('Concurrency must be a positive integer');
    }
    const tasks: { name: string; run: () => Promise<void> }[] = [];
    for (const test of this.tests) {
      try {
        const targets = await test.targets();
        for (const target of targets) {
          tasks.push({
            name: `${test.suite} / ${
              targets.length === 1
                ? test.name
                : `${test.name} [${target.value}]`
            }`,
            run: () => test.run(target),
          });
        }
      } catch (error) {
        tasks.push({
          name: `${test.suite} / ${test.name}`,
          run: async () => {
            throw error;
          },
        });
      }
    }

    const reporter = reporters[format]();
    reporter.write('TAP version 13');
    let failed = false;
    let next = 0;
    let completed = 0;
    async function worker() {
      while (next < tasks.length) {
        const task = tasks[next++]!;
        let error: unknown;
        let passed = true;
        try {
          await task.run();
        } catch (cause) {
          passed = false;
          error = cause;
          failed = true;
        }
        reporter.write(`${passed ? 'ok' : 'not ok'} ${++completed} - ${tapName(task.name)}`);
        if (!passed) {
          reporter.write('  ---');
          reporter.write('  operator: fail');
          reporter.write(`  stack: ${JSON.stringify(inspect(error, { depth: 6 }))}`);
          reporter.write('  ...');
        }
        reporter.write('# tests completed');
      }
    }

    await Promise.all(Array.from(
      { length: Math.min(concurrency, tasks.length) },
      () => worker(),
    ));
    reporter.write(`1..${tasks.length}`);
    await reporter.end(tasks.length, !failed);
    return !failed;
  }
}

export async function collectTests(
  base_factorio: FactorioInstanceModded,
  root_path: string,
  suite_glob?: string,
  test_glob?: string,
): Promise<Tests> {
  const tests: Test[] = [];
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
      const test = new Test(
        testPath,
        entry.name,
        suite.name,
        spec,
        base_factorio,
      );
      const control = path.join(testPath, 'control.lua');
      try {
        if ((await fsp.stat(control)).isFile()) test.control_lua = control;
        else throw new Error(`Not a file: ${control}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      tests.push(test);
    }
  }
  return new Tests(root_path, tests, base_factorio);
}

export async function collectAndRunTests(
  binary_path: string,
  root_path: string,
  suite_glob?: string,
  test_glob?: string,
  concurrency = 2,
) {
  // Load the base Factorio instance.
  const f = await createFactorioInstance(binary_path, true);
  const base_factorio = await createModdedFactorioInstance(f, false);

  // Assemble the tests to run.
  const tests = await collectTests(
    base_factorio,
    root_path,
    suite_glob,
    test_glob,
  );

  if (!tests.tests.length) {
    throw new Error(`No tests found in ${root_path} matching the filter`);
  }

  // Run all collected tests.
  return tests.runAll(concurrency);
}
