import { readFile } from 'node:fs/promises';
import { Ajv, type ValidateFunction } from 'ajv';
import type {
  ModSettingsScopeName,
  ModSettingsValue,
} from '../factorio/mod-settings.ts';
import schema from './tests-schema.json' with { type: 'json' };

export interface TJBaseTestSpec {
  /** Name of test, unique within the json file */
  name: string;
  /** Number of ticks to run the test for */
  ticks?: number;
  /** Argument to pass to the test as factorio's `--test-arg` */
  arg?: string;
  /** Additional arguments to pass to Factorio */
  factorioArgs?: string[];
  /** Starting from base Factorio's modlist, adjust the enabled/disabled state of mods according to this mapping */
  adjustMods?: { [modname: string]: string | boolean };
  /** Whether to disable mods not listed in `adjustMods` */
  disableUnlistedMods?: boolean;
  /** Whether to also disable `base` when `disableUnlistedMods` is true */
  allowDisableBaseMod?: boolean;
  /** Mod settings to apply for the test */
  settings?: {
    scope: ModSettingsScopeName;
    name: string;
    value: ModSettingsValue<string> | { type: 'none'; value?: undefined };
  }[];
  /** How to format results for this test. This is used in jarg's vscode runner but IGNORED by Factr. Factr always outputs the format the CLI asks for for all tests. */
  results?: { format: 'tap'; filename: string };
}

export interface TJSaveTestSpec extends TJBaseTestSpec {
  save: string;
}
export interface TJScenarioTestSpec extends TJBaseTestSpec {
  scenario: string;
}

export type TestsJsonSpec = TJSaveTestSpec | TJScenarioTestSpec;

export type TestsJson = TestsJsonSpec[];

const ajv = new Ajv({ allErrors: true });
let validateTestsJson: ValidateFunction<TestsJson> | undefined;

export async function loadTestsJson(path: string): Promise<TestsJson> {
  const validate = (validateTestsJson ??= ajv.compile<TestsJson>(schema));
  const data: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!validate(data)) {
    throw new Error(
      `Invalid tests.json ${path}: ${ajv.errorsText(validate.errors, { separator: '; ' })}`,
    );
  }
  return data;
}
