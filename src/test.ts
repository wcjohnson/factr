import type { ModSetting } from './factorio/mod-settings.ts';
import type { ConfigIniValue } from './factorio/config-ini.ts';

import * as path from 'node:path';
import type { FactorioInstanceModded } from './factorio/factorio-instance.ts';
import { Cleanroom } from './cleanroom.ts';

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

  async run() {
    // Create a cleanroom starting from the base factorio
    const cleanroom = new Cleanroom(this.base_factorio);
    try {
      await cleanroom.setup();
      // Create and save config.ini from spec
      // Install mods from spec
      // If there is a control.lua, create a nonce mod/scenario and enable it
      // Save modlist
      // Create and save mod settings from spec
      // Launch factorio with appropriate args. If there is a control.lua, use the nonce mod/scenario. Otherwise, use the scenario or save specified in the test spec. (Only one of the two may be given; if both are given it's a malformed spec.)
    } catch (err) {
      await cleanroom.teardown();
      throw err;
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

  async runAll() {
    // Run all tests and generate output.
  }
}

async function collectTests(
  base_factorio: FactorioInstanceModded,
  root_path: string,
  suite_glob?: string,
  test_glob?: string,
): Promise<Tests> {
  // Implementation for collecting tests goes here.
  // Iterate the root path, matching globs for suites and tests, creating
  // a Test object for each matching test.
}
