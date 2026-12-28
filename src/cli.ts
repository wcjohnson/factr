#!/usr/bin/env node

import { Command } from "commander";

const program = new Command()
  .name("factr")
  .usage("[--help]")
  .addHelpText("before", "factr - Factorio Automated CLI Test Runner\n")
  .helpOption(false)
  .option("-h, --help", "Show this help message")
  .allowExcessArguments(false)
  .showHelpAfterError("Run factr --help for usage.");

program.parse();
program.outputHelp();
