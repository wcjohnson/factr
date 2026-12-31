#!/usr/bin/env node

import { Command, Option } from "commander";
import { Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tapArc from "tap-arc/src/tap-arc.js";
import { factr } from "./index.ts";
import { agentSkill } from "./agent-skill.ts";

function specReporter(
  input: Readable,
  output: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  const reader = tapArc(input, output, {
    color: output === process.stdout && Boolean(process.stdout.isTTY),
    showDiff: true,
    verbose: true,
  });
  return new Promise((resolve, reject) => {
    let passed = false;
    reader.once("done", ({ summary, plan, ok }: {
      summary: { total: number };
      plan?: { end: number };
      ok: boolean;
    }) => {
      if (!plan || summary.total !== plan.end) {
        reject(new Error("TAP reporter did not parse the expected test results"));
      } else {
        passed = ok;
      }
    });
    reader.once("end", () => resolve(passed));
    reader.once("error", reject);
    input.once("error", reject);
  });
}

async function tapReporter(input: Readable): Promise<boolean> {
  // Validate TAP for exit status while discarding the formatted report.
  const discard = new Writable({
    write(_chunk, _encoding, callback) { callback(); },
  });
  const [passed] = await Promise.all([
    specReporter(input, discard),
    pipeline(input, process.stdout, { end: false }),
  ]);
  return passed;
}

const reporters = { spec: specReporter, tap: tapReporter };

const program = new Command()
  .name("factr")
  .usage("[--help]")
  .addHelpText("before", "factr - Factorio Automated CLI Test Runner\n")
  .helpOption(false)
  .option("-h, --help", "Show this help message")
  .option("--agent-skill", "Print the Factorio mod testing agent skill")
  .option("--factorio-path <path>", "Factorio executable (detected when omitted)")
  .option("--tests-path <path>", "Root directory containing test suites")
  .option("--test-filter, --tests-filter <glob>", "Select suite glob or suite glob/test glob")
  .option("--jobs <count>", "Maximum concurrent tests (positive integer or cores)", "2")
  .addOption(new Option("--output <format>", "Output format")
    .choices(["spec", "tap"]).default("spec"))
  .allowExcessArguments(false)
  .showHelpAfterError("Run factr --help for usage.");

function fail(message: string): never {
  program.error(message);
  throw new Error(message);
}

program.parse();
const options = program.opts<{
  help?: boolean;
  agentSkill?: boolean;
  factorioPath?: string;
  testsPath?: string;
  testsFilter?: string;
  jobs: string;
  output: keyof typeof reporters;
}>();
if (options.help || process.argv.length === 2) {
  program.outputHelp();
} else if (options.agentSkill) {
  process.stdout.write(agentSkill);
} else {
  const testsPath = options.testsPath;
  if (!testsPath) fail("--tests-path is required");
  const jobs = options.jobs === "cores"
    ? "cores"
    : (/^\d+$/.test(options.jobs) ? Number(options.jobs) : NaN);

  let output: Readable;
  try {
    output = factr({ ...options, testsPath, jobs }).tap;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  try {
    if (!(await reporters[options.output](output))) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
