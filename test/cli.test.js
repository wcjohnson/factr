import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

for (const args of [[], ["--help"], ["-h"]]) {
  test(`shows help for ${JSON.stringify(args)}`, () => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: factr/);
    assert.match(result.stdout, /-h, --help\s+Show this help message/);
    assert.equal(result.stderr, "");
  });
}

for (const [args, error] of [
  [["--unknown"], /unknown option '--unknown'/],
  [["unexpected"], /too many arguments/],
  [["--help", "--unknown"], /unknown option '--unknown'/],
  [["unexpected", "-h"], /too many arguments/],
  [["--factorio-path", "factorio"], /--tests-path is required/],
  [["--tests-path", "tests", "--tests-filter", "suite/"], /--tests-filter must be/],
  [["--tests-path", "tests", "--jobs", "0"], /--jobs must be/],
  [["--tests-path", "tests", "--jobs", "1.5"], /--jobs must be/],
  [["--tests-path", "tests", "--jobs", "many"], /--jobs must be/],
  [["--tests-path", "tests", "--output", "unknown"], /Allowed choices are spec, tap/],
]) {
  test(`rejects unsupported arguments for ${JSON.stringify(args)}`, () => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.match(result.stderr, /Run factr --help for usage\./);
    assert.equal(result.stdout, "");
  });
}
