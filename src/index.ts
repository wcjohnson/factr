import { availableParallelism } from 'node:os';
import { Readable } from 'node:stream';
import {
  createFactorioInstance,
  createModdedFactorioInstance,
} from './factorio/factorio-instance.ts';
import { findFactorioBinaryPath } from './factorio/find-factorio.ts';
import { collectTests } from './test.ts';
import { validateTimeout } from './util/spawn.ts';

export { BeforeHookContext, AfterHookContext } from './hooks.ts';
export type {
  BeforeHookContext as TestHookContext,
  AfterHookContext as TestAfterHookContext,
  BeforeHookResult,
  AfterHookResult,
  TestResult as TestHookResult,
  TestHooks,
} from './hooks.ts';

export interface FactrOptions {
  /** Root directory containing test suites. */
  testsPath: string;
  /** Factorio executable; detected when omitted. */
  factorioPath?: string;
  /** Suite glob, optionally followed by /test-glob. */
  testsFilter?: string;
  /** Maximum concurrent tests. Defaults to 2. */
  jobs?: number | 'cores';
  /** Per-subprocess wall-clock timeout in milliseconds. Unlimited when omitted. */
  timeout?: number;
  /** Cancel this run, terminating active children and awaiting cleanup. */
  signal?: AbortSignal;
}

/**
 * Execute factr with the given options. If any tests were run, a TAP stream will be returned.
 */
export function factr(options: FactrOptions): { tap: Readable } {
  if (!options.testsPath) throw new Error('--tests-path is required');
  validateTimeout(options.timeout);
  const filter = options.testsFilter?.split('/');
  if (filter && (filter.length > 2 || filter.some((part) => !part))) {
    throw new Error('--tests-filter must be <suite-glob>[/<tests-glob>]');
  }
  const jobs =
    options.jobs === 'cores' ? availableParallelism() : (options.jobs ?? 2);
  if (!Number.isSafeInteger(jobs) || jobs < 1) {
    throw new Error("--jobs must be a positive integer or 'cores'");
  }
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  async function* run() {
    signal.throwIfAborted();
    const binary = options.factorioPath ?? (await findFactorioBinaryPath());
    if (!binary) {
      throw new Error('Factorio executable not found; supply --factorio-path');
    }
    const factorio = await createFactorioInstance(binary, true);
    const base = await createModdedFactorioInstance(factorio, false);
    const tests = await collectTests(
      base,
      options.testsPath,
      filter?.[0],
      filter?.[1],
    );
    signal.throwIfAborted();
    yield* tests.runAll(jobs, options.timeout, signal);
  }
  const iterator = run();
  const source = {
    next: () => iterator.next(),
    return: () => {
      controller.abort(new Error('Test run cancelled by TAP consumer'));
      return iterator.return(undefined);
    },
    throw: (error: unknown) => {
      controller.abort(error);
      return iterator.throw(error);
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return { tap: Readable.from(source, { objectMode: false }) };
}
