export interface TestResult {
  /** Name of the resolved test. */
  name: string;
  /** Did the test pass? */
  passed: boolean;
  /** Whether the Factorio process was successfully spawned. */
  ran: boolean;
  /** Whether the subprocess exceeded its wall-clock timeout. */
  timedOut?: boolean;
  /** Whether combined stdout and stderr exceeded the capture limit. */
  outputLimitExceeded?: boolean;
  /** Captured standard output of the test process. */
  stdout?: string;
  /** Captured standard error of the test process. */
  stderr?: string;
  /** JavaScript error thrown during hook or test execution that caused the test to fail, if any. */
  error?: unknown;
  /** Replace this result's output with these results. Must be non-empty and acyclic; replacements may themselves be replaced. */
  replaceWith?: TestResult[];
}
