import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { agentSkill } from "../dist/agent-skill.js";
import testSchema from "../dist/test.schema.json" with { type: "json" };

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
  [["unexpected", "-h"], /too many arguments/],
  [["--factorio-path", "factorio"], /--tests-path is required/],
  [["--tests-path", "tests", "--tests-filter", "suite/"], /--tests-filter must be/],
  [["--tests-path", "tests", "--test-filter", "suite/"], /--tests-filter must be/],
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
