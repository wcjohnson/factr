import type { Cleanroom } from './cleanroom.ts';
import type { FactorioInstanceModded } from './factorio/factorio-instance.ts';
import type { Test } from './test.ts';

export interface TestResult {
  passed: boolean;
  output?: Awaited<ReturnType<FactorioInstanceModded['run']>>;
  error?: unknown;
}

/** Base context for hook execution, providing access to the test and cleanroom environment */
class HookContext {
  test: Test;
  cleanroom: Cleanroom;

  constructor(test: Test, cleanroom: Cleanroom) {
    this.test = test;
    this.cleanroom = cleanroom;
  }
}

/** Data and methods passed to a `before` hook */
export class BeforeHookContext extends HookContext {}

/** Data and methods passed to an `after` hook */
export class AfterHookContext extends HookContext {
  readonly result: Readonly<TestResult>;

  constructor(test: Test, cleanroom: Cleanroom, result: TestResult) {
    super(test, cleanroom);
    this.result = { ...result };
  }
}

/** Result type returned by a `before` hook */
export type BeforeHookResult = void;

/** Result type returned by an `after` hook */
export interface AfterHookModifiedResult {
  passed: boolean;
}

export type AfterHookResult = void | AfterHookModifiedResult;

export interface TestHooks {
  before?: (context: BeforeHookContext) => Promise<BeforeHookResult>;
  after?: (context: AfterHookContext) => Promise<AfterHookResult>;
}
