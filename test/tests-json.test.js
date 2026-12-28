import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ajv } from "ajv";
import { loadTestsJson } from "../dist/tests-json/tests-json.js";

async function fixture(t, contents) {
  const directory = await mkdtemp(join(tmpdir(), "factr-tests-json-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "tests.json");
  await writeFile(path, contents);
  return path;
}

test("compiles the schema only on the first load", async (t) => {
  const compile = t.mock.method(Ajv.prototype, "compile");
  const schemaCompilations = () => compile.mock.calls.filter(
    (call) => call.arguments[0]?.title === "Factorio Mod tests.json",
  ).length;
  const module = await import("../dist/tests-json/tests-json.js?lazy-compile");
  assert.equal(schemaCompilations(), 0);

  const path = await fixture(t, "[]");
  const first = module.loadTestsJson(path);
  assert.equal(schemaCompilations(), 1);
  const second = module.loadTestsJson(path);
  assert.deepEqual(await Promise.all([first, second]), [[], []]);
  await module.loadTestsJson(path);
  assert.equal(schemaCompilations(), 1);
});

test("loads valid test specifications", async (t) => {
  const specs = [
    { name: "save suite", save: "test.zip", ticks: 10 },
    {
      name: "scenario suite",
      scenario: "test-scenario",
      settings: [
        { scope: "startup", name: "enabled", value: { type: "bool", value: true } },
        { scope: "runtime-global", name: "reset", value: { type: "none" } },
      ],
    },
  ];
  assert.deepEqual(await loadTestsJson(await fixture(t, JSON.stringify(specs))), specs);
});

for (const [description, value] of [
  ["a non-array", {}],
  ["a missing name", [{ save: "test.zip" }]],
  ["both save and scenario", [{ name: "test", save: "test.zip", scenario: "test" }]],
  ["a setting without a value", [{ name: "test", save: "test.zip", settings: [
    { scope: "startup", name: "setting", value: { type: "string" } },
  ] }]],
  ["a none setting with a value", [{ name: "test", save: "test.zip", settings: [
    { scope: "startup", name: "setting", value: { type: "none", value: 1 } },
  ] }]],
]) {
  test(`rejects ${description}`, async (t) => {
    const path = await fixture(t, JSON.stringify(value));
    await assert.rejects(loadTestsJson(path), /Invalid tests\.json/);
  });
}

test("rejects malformed JSON", async (t) => {
  await assert.rejects(loadTestsJson(await fixture(t, "{")), SyntaxError);
});

test("propagates file read errors", async (t) => {
  const path = await fixture(t, "[]");
  await rm(path);
  await assert.rejects(loadTestsJson(path), { code: "ENOENT" });
});
