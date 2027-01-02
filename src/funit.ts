import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestResult } from './result.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class FUnitOutputDirectoryNotFoundError extends Error {
  constructor(cause: unknown) {
    super("FUnit output directory doesn't exist", { cause });
  }
}

/**
 * Read FUnit reports, naming results `[prefix/]report-filename/test-name`.
 * Failed tests and errors fail; skipped tests pass. Other statuses are omitted.
 */
export async function readFUnitReports(
  reportsPath: string,
  namePrefix?: string,
): Promise<TestResult[]> {
  const entries = await readdir(reportsPath, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        throw new FUnitOutputDirectoryNotFoundError(error);
      }
      throw error;
    },
  );
  const files = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.startsWith('funit-report') &&
        entry.name.endsWith('.json'),
    )
    .map((entry) => entry.name)
    .sort();
  const results: TestResult[] = [];
  for (const file of files) {
    const reportPath = join(reportsPath, file);
    const text = await readFile(reportPath, 'utf8');
    try {
      const report: unknown = JSON.parse(text);
      if (
        !isRecord(report) ||
        !isRecord(report.results) ||
        !Array.isArray(report.results.tests)
      ) {
        throw new TypeError('Expected a results.tests array');
      }
      const tests: unknown[] = report.results.tests;
      for (const test of tests) {
        if (
          !isRecord(test) ||
          typeof test.name !== 'string' ||
          typeof test.status !== 'string'
        ) {
          throw new TypeError('Expected a test name and status');
        }
        if (
          test.status !== 'passed' &&
          test.status !== 'failed' &&
          test.status !== 'error' &&
          test.status !== 'skipped'
        ) {
          continue;
        }
        const result: TestResult = {
          name: `${namePrefix ? `${namePrefix}/` : ''}${file}/${test.name}`,
          passed: test.status !== 'failed' && test.status !== 'error',
          ran: true,
        };
        for (const stream of ['stdout', 'stderr'] as const) {
          const output = test[stream];
          if (output !== undefined) {
            if (
              !Array.isArray(output) ||
              !output.every((line: unknown) => typeof line === 'string')
            ) {
              throw new TypeError(`Expected ${stream} to contain strings`);
            }
            result[stream] = output.join('\n');
          }
        }
        if (!result.passed) {
          if (
            (test.message !== undefined && typeof test.message !== 'string') ||
            (test.trace !== undefined && typeof test.trace !== 'string')
          ) {
            throw new TypeError('Expected failure message and trace strings');
          }
          const error = new Error(
            test.message ?? `FUnit test failed: ${test.name}`,
          );
          if (test.trace !== undefined) {
            error.stack = `${error.name}: ${error.message}\n${test.trace}`;
          }
          result.error = error;
        }
        results.push(result);
      }
    } catch (error) {
      throw new Error(`Failed to decode funit output: ${reportPath}`, {
        cause: error,
      });
    }
  }
  return results;
}
