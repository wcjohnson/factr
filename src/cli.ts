#!/usr/bin/env node

import { Command } from "commander";
import { availableParallelism } from "node:os";
import { findFactorioBinaryPath } from "./factorio/find-factorio.ts";

const program = new Command()
  .name("factr")
  .usage("[--help]")
  .addHelpText("before", "factr - Factorio Automated CLI Test Runner\n")
  .helpOption(false)
  .option("-h, --help", "Show this help message")
  .option("--factorio-path <path>", "Factorio executable (detected when omitted)")
  .option("--tests-path <path>", "Root directory containing test suites")
  .option("--tests-filter <glob>", "Select suite glob or suite glob/test glob")
  .option("--jobs <count>", "Maximum concurrent tests (positive integer or cores)", "2")
  .allowExcessArguments(false)
  .showHelpAfterError("Run factr --help for usage.");

function fail(message: string): never {
  program.error(message);
  throw new Error(message);
}

program.parse();
const options = program.opts<{
  help?: boolean;
  factorioPath?: string;
  testsPath?: string;
  testsFilter?: string;
  jobs: string;
}>();
if (options.help || process.argv.length === 2) {
  program.outputHelp();
} else {
  const testsPath = options.testsPath;
  if (!testsPath) fail("--tests-path is required");
  const filter = options.testsFilter?.split("/");
  if (filter && (filter.length > 2 || filter.some((part) => !part))) {
    fail("--tests-filter must be <suite-glob>[/<tests-glob>]");
  }
  const jobs = options.jobs === "cores"
    ? availableParallelism()
    : Number(options.jobs);
  if (
    (options.jobs !== "cores" && !/^\d+$/.test(options.jobs)) ||
    !Number.isSafeInteger(jobs) || jobs < 1
  ) {
    fail("--jobs must be a positive integer or 'cores'");
  }
  const factorioPath = options.factorioPath ?? await findFactorioBinaryPath();
  if (!factorioPath) {
    fail("Factorio executable not found; supply --factorio-path");
  }

  try {
    const { collectAndRunTests } = await import("./test.ts");
    if (!(await collectAndRunTests(
      factorioPath,
      testsPath,
      filter?.[0],
      filter?.[1],
      jobs,
    ))) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
