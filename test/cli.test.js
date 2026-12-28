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

test("rejects unsupported arguments", () => {
  const result = spawnSync(process.execPath, [cli, "--unknown"], {
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown argument: --unknown/);
  assert.equal(result.stdout, "");
});
