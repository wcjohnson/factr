#!/usr/bin/env node

import { Command, Option } from 'commander';
import { readFile } from 'node:fs/promises';
import { PassThrough, Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import tapArc from 'tap-arc/src/tap-arc.js';
import { factr } from './index.ts';
import { agentSkill } from './agent-skill.ts';

function specReporter(
  input: Readable,
  output: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  const reporterInput = new PassThrough();
  const reader = tapArc(reporterInput, output, {
    color: output === process.stdout && Boolean(process.stdout.isTTY),
    showDiff: true,
    verbose: true,
  });
  return new Promise((resolve, reject) => {
    let passed = false;
    reader.once(
      'done',
      ({
        summary,
        plan,
        ok,
      }: {
        summary: { total: number };
        plan?: { end: number };
        ok: boolean;
      }) => {
        if (!plan || summary.total !== plan.end) {
          reject(
            new Error('TAP reporter did not parse the expected test results'),
          );
        } else {
          passed = ok;
        }
      },
    );
    reader.once('end', () => resolve(passed));
    reader.once('error', reject);
    input.once('error', (error) => {
      input.unpipe(reporterInput);
      reporterInput.end();
      reject(error);
    });
    input.pipe(reporterInput);
  });
}

async function tapReporter(input: Readable): Promise<boolean> {
  // Validate TAP for exit status while discarding the formatted report.
  const discard = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const [passed] = await Promise.all([
    specReporter(input, discard),
    pipeline(input, process.stdout, { end: false }),
  ]);
  return passed;
}

const reporters = { spec: specReporter, tap: tapReporter };

const { version }: { version: string } = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);

const program = new Command()
  .name('factorio-factr')
  .usage('[--help]')
  .addHelpText(
    'before',
    `factorio-factr ${version} - Factorio Automated CLI Test Runner\n`,
  )
  .helpOption(false)
  .option('-h, --help', 'Show this help message')
  .option('--version', 'Print the version')
  .option('--agent-skill', 'Print the Factorio mod testing agent skill')
  .option(
    '--factorio-path <path>',
    'Factorio executable (detected when omitted)',
  )
  .option('--tests-path <path>', 'Root directory containing test suites')
  .option(
    '--test-filter, --tests-filter <glob>',
    'Select suite glob or suite glob/test glob',
  )
  .option(
    '--jobs <count>',
    'Maximum concurrent tests (positive integer or cores)',
    '2',
  )
  .option(
    '--timeout <milliseconds>',
    'Wall-clock timeout for each test (unlimited when omitted)',
  )
  .addOption(
    new Option('--output <format>', 'Output format')
      .choices(['spec', 'tap'])
      .default('spec'),
  )
  .allowExcessArguments(false)
  .showHelpAfterError('Run factorio-factr --help for usage.');

function fail(message: string): never {
  program.error(message);
  throw new Error(message);
}

program.parse();
const options = program.opts<{
  help?: boolean;
  version?: boolean;
  agentSkill?: boolean;
  factorioPath?: string;
  testsPath?: string;
  testsFilter?: string;
  jobs: string;
  timeout?: string;
  output: keyof typeof reporters;
}>();
if (options.help || process.argv.length === 2) {
  program.outputHelp();
} else if (options.version) {
  process.stdout.write(`${version}\n`);
} else if (options.agentSkill) {
  process.stdout.write(agentSkill);
} else {
  const testsPath = options.testsPath;
  if (!testsPath) fail('--tests-path is required');
  const jobs =
    options.jobs === 'cores'
      ? 'cores'
      : /^\d+$/.test(options.jobs)
        ? Number(options.jobs)
        : NaN;
  const { timeout: timeoutInput, ...runnerOptions } = options;
  const timeout =
    timeoutInput === undefined
      ? undefined
      : /^\d+$/.test(timeoutInput)
        ? Number(timeoutInput)
        : NaN;

  let output: Readable;
  const controller = new AbortController();
  try {
    output = factr({
      ...runnerOptions,
      testsPath,
      jobs,
      ...(timeout === undefined ? {} : { timeout }),
      signal: controller.signal,
    }).tap;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const signalCodes =
    process.platform === 'win32'
      ? { SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 }
      : { SIGINT: 130, SIGTERM: 143 };
  const handlers = Object.entries(signalCodes).map(([signal, code]) => {
    const handler = () => {
      if (controller.signal.aborted) return;
      process.exitCode = code;
      controller.abort(new Error(`Test run cancelled by ${signal}`));
    };
    process.on(signal, handler);
    return { signal, handler };
  });
  try {
    if (!(await reporters[options.output](output))) {
      if (!controller.signal.aborted) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error);
    if (!controller.signal.aborted) process.exitCode = 1;
  } finally {
    for (const { signal, handler } of handlers) process.off(signal, handler);
  }
}
