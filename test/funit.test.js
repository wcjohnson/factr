import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import test from "node:test";
import { readFUnitReports } from "../dist/funit.js";
import { AfterHookContext } from "../dist/hooks.js";
import { Tests } from "../dist/test.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "factr-funit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function report(tests) {
  return JSON.stringify({
    reportFormat: "CTRF",
    specVersion: "0.2.0",
    results: {
      tool: { name: "funit" },
      summary: { tests: tests.length, passed: 0, failed: 0, skipped: 0, pending: 0, other: 0, start: 0, stop: 0 },
      tests,
    },
  });
}

test("reads and concatenates FUnit reports in filename and test order", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "funit-report-b.json"), report([
    { name: "skipped", status: "skipped", duration: 0 },
    { name: "pending", status: "pending", duration: 0 },
    { name: "other", status: "other", duration: 0 },
  ]));
  await writeFile(join(root, "funit-report-a.json"), report([
    { name: "passed", status: "passed", duration: 1, stdout: ["line one", "line two"], stderr: [] },
    { name: "failed", status: "failed", duration: 1, message: "assertion failed", trace: "at test.lua:42", stderr: ["diagnostic"] },
    { name: "no details", status: "failed", duration: 1 },
  ]));
  await writeFile(join(root, "funit-report-a.json.bak"), "not JSON");
  await writeFile(join(root, "unrelated.json"), "not JSON");
  await mkdir(join(root, "funit-report-directory.json"));

  const results = await readFUnitReports(root);
  assert.deepEqual(results.map(({ name, passed, ran }) => ({ name, passed, ran })), [
    { name: "funit-report-a.json/passed", passed: true, ran: true },
    { name: "funit-report-a.json/failed", passed: false, ran: true },
    { name: "funit-report-a.json/no details", passed: false, ran: true },
    { name: "funit-report-b.json/skipped", passed: true, ran: true },
  ]);
  assert.equal(results[0].stdout, "line one\nline two");
  assert.equal(results[0].stderr, "");
  assert.equal(results[1].stderr, "diagnostic");
  assert.ok(results[1].error instanceof Error);
  assert.equal(results[1].error.message, "assertion failed");
  assert.match(results[1].error.stack, /assertion failed\nat test\.lua:42/);
  assert.match(results[2].error.message, /no details/);

  const tests = new Tests("", [{
    name: "parent",
    run: async () => ({ name: "parent", passed: true, ran: true, replaceWith: results }),
  }], {});
  const tap = await text(Readable.from(tests.runAll()));
  assert.match(tap, /^ok 1 - funit-report-a\.json\/passed$/m);
  assert.match(tap, /^not ok 2 - funit-report-a\.json\/failed$/m);
  assert.match(tap, /assertion failed/);
  assert.match(tap, /^ok 4 - funit-report-b\.json\/skipped$/m);
  assert.match(tap, /\n1\.\.4\n$/);
});

test("prefixes result names and distinguishes identical tests from different reports", async (t) => {
  const root = await fixture(t);
  for (const suffix of ["a", "b"]) {
    await writeFile(join(root, `funit-report-${suffix}.json`), report([
      { name: "same", status: "passed", duration: 1 },
    ]));
  }
  assert.deepEqual((await readFUnitReports(root, "suite/test")).map(({ name }) => name), [
    "suite/test/funit-report-a.json/same",
    "suite/test/funit-report-b.json/same",
  ]);
  assert.deepEqual((await readFUnitReports(root, "")).map(({ name }) => name), [
    "funit-report-a.json/same",
    "funit-report-b.json/same",
  ]);
});

test("FUnit Lua errors remain failures when replacing a failed run", async (t) => {
  const root = await fixture(t);
  const output = join(root, "script-output");
  await mkdir(output);
  await writeFile(join(output, "funit-report-suite.json"), report([
    { name: "passed", status: "passed", duration: 0 },
    { name: "lua error", status: "error", rawStatus: "error", duration: 1,
      message: "attempt to index nil", trace: "at test.lua:42", stdout: ["before error"] },
    { name: "error without details", status: "error", duration: 0 },
  ]));
  const parent = { name: "suite/test", passed: false, ran: true, error: new Error("Factorio failed") };
  const ctx = new AfterHookContext(null, { factorio: { write_data_path: root } }, parent);
  const replacement = await ctx.toFUnitTests();
  assert.deepEqual(replacement.replaceWith.map(({ name, passed, ran }) => ({ name, passed, ran })), [
    { name: "suite/test", passed: false, ran: true },
    { name: "suite/test/funit-report-suite.json/passed", passed: true, ran: true },
    { name: "suite/test/funit-report-suite.json/lua error", passed: false, ran: true },
    { name: "suite/test/funit-report-suite.json/error without details", passed: false, ran: true },
  ]);
  assert.equal(replacement.replaceWith[0].error, parent.error);
  assert.equal(replacement.replaceWith[2].stdout, "before error");
  assert.equal(replacement.replaceWith[2].error.message, "attempt to index nil");
  assert.match(replacement.replaceWith[2].error.stack, /attempt to index nil\nat test\.lua:42/);
  assert.match(replacement.replaceWith[3].error.message, /error without details/);

  const tests = new Tests("", [{
    name: parent.name,
    run: async () => ({ ...parent, ...replacement }),
  }], {});
  const tap = await text(Readable.from(tests.runAll()));
  assert.match(tap, /^not ok 1 - suite\/test$/m);
  assert.match(tap, /Factorio failed/);
  assert.match(tap, /^ok 2 - suite\/test\/funit-report-suite\.json\/passed$/m);
  assert.match(tap, /^not ok 3 - suite\/test\/funit-report-suite\.json\/lua error$/m);
  assert.match(tap, /attempt to index nil/);
  assert.match(tap, /test\.lua:42/);
  assert.match(tap, /^not ok 4 - suite\/test\/funit-report-suite\.json\/error without details$/m);
  assert.match(tap, /\n1\.\.4\n$/);
});

test("FUnit helper preserves process details and requires results after success", async (t) => {
  const root = await fixture(t);
  const output = join(root, "script-output");
  const parent = {
    name: "suite/test", passed: false, ran: true, timedOut: true,
    outputLimitExceeded: true, stdout: "captured", error: new Error("timeout"),
  };
  const context = (result) => new AfterHookContext(null, { factorio: { write_data_path: root } }, result);
  assert.deepEqual((await context(parent).toFUnitTests()).replaceWith, [parent]);
  await assert.rejects(context({ ...parent, passed: true }).toFUnitTests(), /FUnit output directory doesn't exist/);

  await mkdir(output);
  assert.deepEqual((await context(parent).toFUnitTests()).replaceWith, [parent]);
  await assert.rejects(context({ ...parent, passed: true }).toFUnitTests(), /FUnit reports contain no test results/);
  await writeFile(join(output, "funit-report.json"), report([{ name: "pending", status: "pending" }]));
  assert.deepEqual((await context(parent).toFUnitTests()).replaceWith, [parent]);
  await assert.rejects(context({ ...parent, passed: true }).toFUnitTests(), /FUnit reports contain no test results/);

  await writeFile(join(output, "funit-report.json"), report([{ name: "ok", status: "passed" }]));
  assert.deepEqual((await context(parent).toFUnitTests()).replaceWith[0], parent);
  const successful = await context({ ...parent, passed: true }).toFUnitTests();
  assert.deepEqual(successful.replaceWith.map(({ name, passed }) => ({ name, passed })), [
    { name: "suite/test/funit-report.json/ok", passed: true },
  ]);
  await writeFile(join(output, "funit-report.json"), "{");
  await assert.rejects(context(parent).toFUnitTests(), /Failed to decode funit output/);
  await assert.rejects(context({ ...parent, passed: true }).toFUnitTests(), /Failed to decode funit output/);
});

test("returns no results when no matching reports exist", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "report.json"), "{}");
  assert.deepEqual(await readFUnitReports(root), []);
});

test("reports a missing directory or a path that is not a directory", async (t) => {
  const root = await fixture(t);
  const file = join(root, "file");
  await writeFile(file, "");
  for (const path of [join(root, "missing"), file, join(file, "nested")]) {
    await assert.rejects(readFUnitReports(path), (error) => {
      assert.equal(error.message, "FUnit output directory doesn't exist");
      assert.ok(["ENOENT", "ENOTDIR"].includes(error.cause.code));
      return true;
    });
  }
});

test("decodes results without validating report metadata or other statuses", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "funit-report.json"), JSON.stringify({
    reportFormat: "different",
    specVersion: "custom",
    results: { tests: [
      { name: "passed", status: "passed" },
      { name: "ignored", status: "custom" },
    ] },
  }));
  assert.deepEqual(await readFUnitReports(root), [
    { name: "funit-report.json/passed", passed: true, ran: true },
  ]);
});

test("wraps decoding errors and missing required fields with their path", async (t) => {
  const root = await fixture(t);
  const filename = join(root, "funit-report.json");
  for (const contents of [
    "{",
    "null",
    JSON.stringify({ results: {} }),
    JSON.stringify({ results: { tests: {} } }),
    report([{ status: "passed", duration: 0 }]),
    report([{ name: "bad", duration: 0 }]),
    report([{ name: "bad", status: "failed", message: 42, duration: 0 }]),
    report([{ name: "bad", status: "error", message: 42, duration: 0 }]),
    report([{ name: "bad", status: "error", trace: 42, duration: 0 }]),
    report([{ name: "bad", status: "passed", stdout: ["line", 42], duration: 0 }]),
  ]) {
    await writeFile(filename, contents);
    await assert.rejects(readFUnitReports(root), (error) => {
      assert.match(error.message, /^Failed to decode funit output:/);
      assert.ok(error.message.includes(filename));
      assert.ok(error.cause instanceof Error);
      return true;
    });
  }
});
