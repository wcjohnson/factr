import type { Cleanroom } from './cleanroom.ts';
import type { Test } from './test.ts';
import type { TestResult } from './result.ts';
import { readFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  FUnitOutputDirectoryNotFoundError,
  readFUnitReports,
} from './funit.ts';

/** Base context for hook execution, providing access to the test and cleanroom environment */
class HookContext {
  _test: Test;
  _cleanroom: Cleanroom;

  constructor(test: Test, cleanroom: Cleanroom) {
    this._test = test;
    this._cleanroom = cleanroom;
  }
}

/** Data and methods passed to a `before` hook */
export class BeforeHookContext extends HookContext {
  /** Copy a file from the test directory to the cleanroom's data directory */
  copyFileToDataDir(srcPath: string, destPath?: string): Promise<void> {
    const srcFullPath = resolve(this._test.path, srcPath);
    const destFullPath = join(
      this._cleanroom.factorio.write_data_path,
      destPath ?? srcPath,
    );
    return copyFile(srcFullPath, destFullPath);
  }
}

/** Data and methods passed to an `after` hook */
export class AfterHookContext extends HookContext {
  readonly result: Readonly<TestResult>;

  constructor(test: Test, cleanroom: Cleanroom, result: TestResult) {
    super(test, cleanroom);
    this.result = { ...result };
  }

  /** Read the log file emitted by Factorio during the test run */
  readLog(): Promise<string> {
    return readFile(
      join(this._cleanroom.factorio.write_data_path, 'factorio-current.log'),
      'utf8',
    );
  }

  /** Read the captured standard output of the test process */
  readStdout(): string | undefined {
    return this.result.stdout;
  }

  /** Read a file from the `script-output` directory of the test run */
  readScriptOutput(fileName: string): Promise<string> {
    return readFile(
      join(this._cleanroom.factorio.write_data_path, 'script-output', fileName),
      'utf8',
    );
  }

  /** Read FUnit test results from the `funit-report.json` files */
  async readFUnitReports(): Promise<TestResult[]> {
    const scriptOutputPath = join(
      this._cleanroom.factorio.write_data_path,
      'script-output',
    );
    return await readFUnitReports(scriptOutputPath, this.result.name);
  }

  async toFUnitTests(): Promise<{ replaceWith: TestResult[] }> {
    const { replaceWith: _replaceWith, ...parent } = this.result;
    let reports: TestResult[];
    try {
      reports = await this.readFUnitReports();
    } catch (error) {
      if (
        !this.result.passed &&
        error instanceof FUnitOutputDirectoryNotFoundError
      ) {
        return { replaceWith: [parent] };
      }
      throw error;
    }
    if (reports.length === 0) {
      if (!this.result.passed) return { replaceWith: [parent] };
      throw new Error('FUnit reports contain no test results');
    }
    return {
      replaceWith: this.result.passed ? reports : [parent, ...reports],
    };
  }
}

/** Result type returned by a `before` hook */
export type BeforeHookResult = void;

/** Result type returned by an `after` hook */
export type AfterHookModifiedResult =
  | { passed: boolean; replaceWith?: TestResult[] }
  | { passed?: boolean; replaceWith: TestResult[] };

export type AfterHookResult = void | AfterHookModifiedResult;

export interface TestHooks {
  before?: (context: BeforeHookContext) => Promise<BeforeHookResult>;
  after?: (context: AfterHookContext) => Promise<AfterHookResult>;
}
