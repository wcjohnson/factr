import { readFile } from 'node:fs/promises';
import { Ajv, type ValidateFunction } from 'ajv';
import type {
  ModSettingsScopeName,
  ModSettingsValue,
} from '../factorio/mod-settings.ts';
import schema from './tests-schema.json' with { type: 'json' };

export interface TJBaseTestSpec {
  name: string; // test suite name, unique within mod
  ticks?: number;
  arg?: string;

  factorioArgs?: string[];

  adjustMods?: { [modname: string]: string | boolean };
  disableUnlistedMods?: boolean;
  allowDisableBaseMod?: boolean;

  settings?: {
    scope: ModSettingsScopeName;
    name: string;
    value: ModSettingsValue<string> | { type: 'none'; value?: undefined };
  }[];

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
