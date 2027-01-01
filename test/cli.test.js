import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { agentSkill } from "../dist/agent-skill.js";
import testSchema from "../dist/test.schema.json" with { type: "json" };
import packageInfo from "../package.json" with { type: "json" };

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

test("exposes the CLI under the package name", () => {
  assert.deepEqual(packageInfo.bin, { "factorio-factr": "dist/cli.js" });
});

test("full-suite setup honors the Factorio override and rejects missing executables", () => {
  const setup = new URL("./integration-setup.js", import.meta.url).href;
  for (const [binary, status] of [
    [process.execPath, 0],
    [`${process.execPath}.missing-factr`, 1],
  ]) {
    const result = spawnSync(process.execPath, [
      "--import", setup, "--eval", "process.stdout.write(process.env.FACTR_INTEGRATION_FACTORIO)",
    ], {
      encoding: "utf8",
      env: { ...process.env, FACTR_INTEGRATION_FACTORIO: binary },
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    if (status === 0) {
      assert.equal(result.stdout, binary);
      assert.equal(result.stderr, "");
    } else {
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Cannot access Factorio executable/);
    }
  }
});

for (const args of [[], ["--help"], ["-h"]]) {
  test(`shows help for ${JSON.stringify(args)}`, () => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes(`factorio-factr ${packageInfo.version} - Factorio Automated CLI Test Runner`));
    assert.match(result.stdout, /Usage: factorio-factr/);
    assert.match(result.stdout, /-h, --help\s+Show this help message/);
    assert.match(result.stdout, /--version\s+Print the version/);
    assert.equal(result.stderr, "");
  });
}

test("prints only the package version without configuring or launching Factorio", () => {
  for (const args of [
    ["--version"],
    ["--version", "--tests-path", "missing-tests", "--factorio-path", "missing-factorio", "--jobs", "invalid"],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${packageInfo.version}\n`);
    assert.equal(result.stderr, "");
  }
});

test("prints the standalone agent skill without configuring or launching Factorio", () => {
  for (const args of [
    ["--agent-skill"],
    ["--agent-skill", "--tests-path", "missing-tests", "--factorio-path", "missing-factorio"],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, agentSkill);
    assert.match(result.stdout, /^---\nname: factorio-factr\ndescription: .+\n---\n/);
    assert.equal(result.stderr, "");
  }
});

test("agent skill test.json examples conform to the runner schema", () => {
  const validate = new Ajv({ allErrors: true }).compile(testSchema);
  const examples = [...agentSkill.matchAll(/```json\n([\s\S]*?)```/g)];
  assert.ok(examples.length > 0, "The skill should include test.json examples");
  for (const [, json] of examples) {
    assert.equal(validate(JSON.parse(json)), true, JSON.stringify(validate.errors));
  }
});

for (const [args, error] of [
  [["--unknown"], /unknown option '--unknown'/],
  [["unexpected"], /too many arguments/],
  [["--help", "--unknown"], /unknown option '--unknown'/],
  [["--version", "--unknown"], /unknown option '--unknown'/],
  [["unexpected", "-h"], /too many arguments/],
  [["--factorio-path", "factorio"], /--tests-path is required/],
  [["--tests-path", "tests", "--tests-filter", "suite/"], /--tests-filter must be/],
  [["--tests-path", "tests", "--test-filter", "suite/"], /--tests-filter must be/],
  [["--tests-path", "tests", "--jobs", "0"], /--jobs must be/],
  [["--tests-path", "tests", "--jobs", "1.5"], /--jobs must be/],
  [["--tests-path", "tests", "--jobs", "many"], /--jobs must be/],
  [["--tests-path", "tests", "--timeout", "0"], /--timeout must be/],
  [["--tests-path", "tests", "--timeout", "-1"], /--timeout must be/],
  [["--tests-path", "tests", "--timeout", "1.5"], /--timeout must be/],
  [["--tests-path", "tests", "--timeout", "many"], /--timeout must be/],
  [["--tests-path", "tests", "--timeout", "2147483648"], /--timeout must be/],
  [["--tests-path", "tests", "--output", "unknown"], /Allowed choices are spec, tap/],
]) {
  test(`rejects unsupported arguments for ${JSON.stringify(args)}`, () => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.match(result.stderr, /Run factorio-factr --help for usage\./);
    assert.equal(result.stdout, "");
  });
}
