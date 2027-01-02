import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { once } from "node:events";
import fsp, { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { text } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ajv } from "ajv";
import tapArc from "tap-arc/src/tap-arc.js";
import { factr, BeforeHookContext, AfterHookContext, SpawnError } from "factorio-factr";
import { FactorioInstance, createFactorioInstance } from "../dist/factorio/factorio-instance.js";
import { Cleanroom } from "../dist/cleanroom.js";
import { ModsDir } from "../dist/factorio/mods-dir.js";
import { ModSettings } from "../dist/factorio/mod-settings.js";
import { ModList } from "../dist/factorio/mod-list.js";
import { Test, Tests, collectTests } from "../dist/test.js";
import { spawn as spawnCaptured } from "../dist/util/spawn.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "factr-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mods = join(root, "base-mods");
  await mkdir(mods);
  return {
    root,
    base: { binary_path: process.execPath, read_data_path: root, mods_dir: new ModsDir(mods) },
  };
}

async function testFolder(root, suite, name, spec, control) {
  const directory = join(root, suite, name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "test.json"), JSON.stringify(spec));
  if (control !== undefined) await writeFile(join(directory, "control.lua"), control);
  return directory;
}

async function writeHooks(directory, source) {
  await writeFile(join(directory, "hooks.mjs"), source);
}

function mockSpawn(t, implementation) {
  const mock = t.mock.method(childProcess, "spawn", implementation);
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return mock;
}

function trackCleanrooms(t) {
  const writePaths = [];
  const setup = Cleanroom.prototype.setup;
  t.mock.method(Cleanroom.prototype, "setup", async function () {
    await setup.call(this);
    writePaths.push(this.factorio.write_data_path);
  });
  return writePaths;
}

async function assertCleanroomsRemoved(writePaths) {
  assert.ok(writePaths.length > 0);
  for (const writePath of writePaths) {
    await assert.rejects(lstat(writePath), { code: "ENOENT" });
  }
}

async function factorioInstall(root) {
  const install = join(root, "install");
  const binary = join(install, "bin", "x64", "factorio.exe");
  const config = join(install, "config");
  await mkdir(join(install, "bin", "x64"), { recursive: true });
  await mkdir(config);
  await writeFile(binary, "");
  await writeFile(join(install, "config-path.cfg"),
    `config-path=${JSON.stringify(config.replaceAll("\\", "/"))}\n`);
  const dataPath = root.replaceAll("\\", "/");
  await writeFile(join(config, "config.ini"),
    `[path]\nread-data=${dataPath}\nwrite-data=${dataPath}\n`);
  return binary;
}

test("compiles the test.json schema only on first use", async (t) => {
  const compile = t.mock.method(Ajv.prototype, "compile");
  const count = () => compile.mock.calls.filter(
    (call) => call.arguments[0]?.title === "Factorio test.json",
  ).length;
  const module = await import("../dist/test.js?lazy-compile");
  assert.equal(count(), 0);
  const { root, base } = await fixture(t);
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "suite", "first", {}, "");
  await testFolder(testsRoot, "suite", "second", {}, "");
  await module.collectTests(base, testsRoot);
  await module.collectTests(base, testsRoot);
  assert.equal(count(), 1);
});

test("collects and filters suites and test folders by glob", async (t) => {
  const { root, base } = await fixture(t);
  const testsRoot = join(root, "tests");
  const saves = await testFolder(testsRoot, "smoke-one", "alpha", { save: "*.zip" });
  await writeFile(join(saves, "a.zip"), "");
  await testFolder(testsRoot, "smoke-one", "beta", { scenario: "base/foo" });
  await testFolder(testsRoot, "other", "alpha", {}, "");
  await mkdir(join(testsRoot, "smoke-one", "not-a-test"));

  const collected = await collectTests(base, testsRoot, "smoke-*", "a*");
  assert.deepEqual(collected.tests.map(({ suite, name }) => [suite, name]), [["smoke-one", "smoke-one/alpha"]]);
  assert.deepEqual((await collectTests(base, testsRoot, "other")).tests.map((item) => item.name), ["other/alpha"]);
});

test("rejects malformed specifications with their path", async (t) => {
  const { root, base } = await fixture(t);
  const testsRoot = join(root, "tests");
  const folder = await testFolder(testsRoot, "suite", "invalid", { ticks: "many" });
  await assert.rejects(collectTests(base, testsRoot), /Invalid test specification.*test\.json/);
  await writeFile(join(folder, "test.json"), "{");
  await assert.rejects(collectTests(base, testsRoot), /Invalid JSON.*test\.json/);
});

test("validates nested test settings from the extracted schema", async (t) => {
  const { root, base } = await fixture(t);
  const testsRoot = join(root, "tests");
  const folder = await testFolder(testsRoot, "suite", "settings", {
    settings: [
      { scope: "startup", name: "color", value: { type: "color", value: { r: 0, g: 0, b: 0, a: 1 } } },
      { scope: "runtime-global", name: "unset", value: { type: "none" } },
    ],
  }, "");
  assert.equal((await collectTests(base, testsRoot)).tests.length, 1);
  await writeFile(join(folder, "test.json"), JSON.stringify({
    settings: [{ scope: "startup", name: "bad", value: { type: "int", value: "invalid" } }],
  }));
  await assert.rejects(collectTests(base, testsRoot), /Invalid test specification/);
});

test("validates per-test maxOutputBytes as a positive safe integer", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "capture", { maxOutputBytes: 1024 }, "");
  assert.equal((await collectTests(base, root)).tests[0].spec.maxOutputBytes, 1024);
  for (const maxOutputBytes of [0, -1, 1.5, "1024", null, 9007199254740992]) {
    await writeFile(join(folder, "test.json"), JSON.stringify({ maxOutputBytes }));
    await assert.rejects(collectTests(base, root), /Invalid test specification.*maxOutputBytes/);
  }
});

test("runs each matching save with isolated config, mods, settings and arguments", async (t) => {
  const { root, base } = await fixture(t);
  const source = join(base.mods_dir.path, "example");
  await mkdir(source);
  await writeFile(join(source, "info.json"), '{"name":"example","version":"1.0.0"}');
  const folder = await testFolder(root, "suite", "saves", {});
  await writeFile(join(folder, "a.zip"), "");
  await writeFile(join(folder, "b.zip"), "");
  await writeFile(join(folder, "ignore.txt"), "");
  const snapshots = [];
  t.mock.method(FactorioInstance.prototype, "run", async function (args) {
    const modDir = args[args.indexOf("--mod-directory") + 1];
    const list = JSON.parse(await readFile(join(modDir, "mod-list.json"), "utf8"));
    const settings = new ModSettings(join(modDir, "mod-settings.dat"));
    assert.equal(await settings.load(), true);
    snapshots.push({
      args, modDir, list,
      config: await readFile(this.config_ini.path, "utf8"),
      setting: settings.get("startup", "test-setting"),
      linked: (await lstat(join(modDir, "example"))).isSymbolicLink(),
    });
  });
  const item = new Test(folder, "saves", "suite", {
    save: "*.zip", ticks: 42, arg: "", mods: { example: true, quality: false, base: false },
    settings: [{ scope: "startup", name: "test-setting", value: { type: "int", value: "12" } }],
    configIni: { general: { locale: "en" } },
  }, base);

  const unresolved = await item.run();
  assert.equal(unresolved.passed, false);
  assert.equal(unresolved.ran, false);
  assert.match(unresolved.error.message, /no single resolved scenario or save/);
  assert.equal(snapshots.length, 0);
  await writeFile(join(folder, "test.json"), JSON.stringify(item.spec));
  const collected = await collectTests(base, root);
  assert.deepEqual(collected.tests.map((test) => test.save), [join(folder, "a.zip"), join(folder, "b.zip")]);
  assert.deepEqual(collected.tests.map((test) => test.name),
    ["a.zip", "b.zip"].map((name) => `suite/saves/${name}`));
  assert.notEqual(collected.tests[0], collected.tests[1]);
  const firstResult = await collected.tests[0].run();
  assert.equal(firstResult.passed, true);
  assert.equal(firstResult.name, "suite/saves/a.zip");
  assert.equal(snapshots.length, 1);
  assert.equal((await collected.tests[1].run()).passed, true);

  assert.equal(snapshots.length, 2);
  assert.notEqual(snapshots[0].modDir, snapshots[1].modDir);
  for (const [index, snapshot] of snapshots.entries()) {
    assert.deepEqual(snapshot.args.slice(0, 6), [
      "--test-save", join(folder, `${index === 0 ? "a" : "b"}.zip`),
      "--test-ticks", "42", "--test-arg", "",
    ]);
    assert.ok(snapshot.list.mods.some((mod) => mod.name === "example" && mod.enabled));
    assert.ok(snapshot.list.mods.some((mod) => mod.name === "quality" && !mod.enabled));
    assert.ok(snapshot.list.mods.some((mod) => mod.name === "base" && !mod.enabled));
    assert.equal(snapshot.list.mods.some((mod) => mod.name === "space-age"), false);
    assert.equal(snapshot.linked, true);
    assert.deepEqual(snapshot.setting, { type: "int", value: 12n });
    assert.match(snapshot.config, /locale=en/);
    await assert.rejects(lstat(snapshot.modDir), { code: "ENOENT" });
  }
  assert.equal(await readFile(join(source, "info.json"), "utf8"), '{"name":"example","version":"1.0.0"}');
});

test("multiple saves use basenames even when matching different directories", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "nested", { save: "**/*.zip" });
  for (const directory of ["one", "two"]) {
    await mkdir(join(folder, directory));
    await writeFile(join(folder, directory, "same.zip"), "");
  }
  const collected = await collectTests(base, root);
  assert.deepEqual(collected.tests.map((test) => test.name), [
    "suite/nested/same.zip", "suite/nested/same.zip",
  ]);
  assert.deepEqual(collected.tests.map((test) => test.save), [
    join(folder, "one", "same.zip"), join(folder, "two", "same.zip"),
  ]);
});

test("expands scenarios in folder mods", async (t) => {
  const { root, base } = await fixture(t);
  const folderMod = join(base.mods_dir.path, "example");
  await mkdir(join(folderMod, "scenarios", "alpha"), { recursive: true });
  await mkdir(join(folderMod, "scenarios", "beta"), { recursive: true });
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "suite", "test", { scenario: "example/*" });
  const collected = await collectTests(base, testsRoot);
  assert.deepEqual(collected.tests.map(({ name, scenario_mod, scenario }) => ({
    name, scenario_mod, scenario,
  })), [
    { name: "suite/test/example/alpha", scenario_mod: "example", scenario: "alpha" },
    { name: "suite/test/example/beta", scenario_mod: "example", scenario: "beta" },
  ]);
  assert.notEqual(collected.tests[0], collected.tests[1]);
  const [single] = await collected.expand(root, "single", "suite", { scenario: "example/a*" });
  assert.equal(single.name, "suite/single/example/alpha");
});

test("rejects scenario globs in ZIP mods but runs exact scenario names", async (t) => {
  const { root, base } = await fixture(t);
  await writeFile(join(base.mods_dir.path, "zipmod_1.0.0.zip"), "zip");
  for (const pattern of ["*", "a?pha", "[ab]eta", "{alpha,beta}", "@(alpha|beta)"]) {
    await assert.rejects(
      new Tests(root, [], base).expand(root, "test", "suite", { scenario: `zipmod/${pattern}` }),
      /Scenario globs are not supported for ZIP mods/,
    );
  }
  const [item] = await new Tests(root, [], base).expand(root, "test", "suite", { scenario: "zipmod/alpha" });
  assert.equal(item.name, "suite/test/zipmod/alpha");
  let args;
  t.mock.method(FactorioInstance.prototype, "run", async function (given) {
    args = given;
    const mods = given[given.indexOf("--mod-directory") + 1];
    assert.equal(await readFile(join(mods, "zipmod_1.0.0.zip"), "utf8"), "zip");
  });
  assert.equal((await item.run()).passed, true);
  assert.deepEqual(args.slice(0, 2), ["--test-scenario", "zipmod/alpha"]);
});

test("rejects control.lua combined with scenario or save before launching Factorio", async (t) => {
  for (const spec of [
    { scenario: "missing/test" },
    { save: "missing.zip" },
    { scenario: "missing/test", save: "missing.zip" },
  ]) {
    await t.test(JSON.stringify(spec), async (t) => {
      const { root, base } = await fixture(t);
      const folder = await testFolder(root, "suite", "conflict", spec, "");
      const diagnostic = /Cannot specify scenario or save.*test\.json.*control\.lua/;
      await assert.rejects(
        new Tests(root, [], base).expand(
          folder, "conflict", "suite", spec, join(folder, "control.lua"),
        ),
        (error) => {
          assert.match(error.message, diagnostic);
          assert.ok(error.message.includes(join(folder, "test.json")));
          return true;
        },
      );
      const run = t.mock.method(FactorioInstance.prototype, "run");
      const collected = await collectTests(base, root);
      assert.equal(collected.tests.length, 0);
      const tap = await text(Readable.from(collected.runAll(1)));
      assert.match(tap, /^not ok 1 - suite\/conflict$/m);
      assert.match(tap, diagnostic);
      assert.equal(run.mock.callCount(), 0);
    });
  }
});

test("control.lua creates a temporary scenario and cleanroom is removed on failure", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "control", {}, "script.finish_test(true)");
  const collected = await collectTests(base, root);
  assert.equal(collected.tests.length, 1);
  const [item] = collected.tests;
  assert.equal(item.name, "suite/control");
  assert.equal(item.scenario, undefined);
  assert.equal(item.scenario_mod, undefined);
  assert.equal(item.save, undefined);
  let modDir;
  t.mock.method(FactorioInstance.prototype, "run", async function (args) {
    modDir = args[args.indexOf("--mod-directory") + 1];
    const scenario = args[args.indexOf("--test-scenario") + 1];
    const mod = scenario.split("/")[0];
    assert.equal(await readFile(join(modDir, mod, "scenarios", "test", "control.lua"), "utf8"), "script.finish_test(true)");
    throw new Error("Factorio failed");
  });
  const result = await item.run();
  assert.equal(result.name, "suite/control");
  assert.equal(result.passed, false);
  assert.match(result.error.message, /Factorio failed/);
  await assert.rejects(lstat(modDir), { code: "ENOENT" });
});

test("reports both execution and teardown failures", async (t) => {
  const { root, base } = await fixture(t);
  const item = new Test(root, "failure", "suite", {}, base);
  item.control_lua = join(root, "control.lua");
  await writeFile(item.control_lua, "");
  const teardown = Cleanroom.prototype.teardown;
  t.mock.method(Cleanroom.prototype, "teardown", async function () {
    await teardown.call(this);
    throw new Error("teardown failed");
  });
  t.mock.method(FactorioInstance.prototype, "run", async () => {
    throw new Error("execution failed");
  });
  const result = await item.run();
  assert.equal(result.passed, false);
  assert.ok(result.error instanceof AggregateError);
  assert.deepEqual(result.error.errors.map((cause) => cause.message), ["execution failed", "teardown failed"]);
});

test("returns preparation and teardown failures without losing either error", async (t) => {
  const { root, base } = await fixture(t);
  const item = new Test(root, "setup", "suite", {}, base);
  item.control_lua = join(root, "control.lua");
  const setupError = new Error("setup failed");
  const teardownError = new Error("teardown failed");
  const setup = Cleanroom.prototype.setup;
  const teardown = Cleanroom.prototype.teardown;
  t.mock.method(Cleanroom.prototype, "setup", async function () {
    await setup.call(this);
    throw setupError;
  });
  t.mock.method(Cleanroom.prototype, "teardown", async function () {
    await teardown.call(this);
    throw teardownError;
  });
  const result = await item.run();
  assert.equal(result.name, "setup");
  assert.equal(result.passed, false);
  assert.equal(result.ran, false);
  assert.ok(result.error instanceof AggregateError);
  assert.deepEqual(result.error.errors, [setupError, teardownError]);
});

test("returns the aborted result without preparing a cleanroom", async (t) => {
  const { root, base } = await fixture(t);
  const item = new Test(root, "cancel", "suite", {}, base);
  const setup = t.mock.method(Cleanroom.prototype, "setup");
  const controller = new AbortController();
  const reason = new Error("already cancelled");
  controller.abort(reason);
  const result = await item.run(undefined, controller.signal);
  assert.deepEqual(result, {
    name: "cancel", passed: false, ran: false, timedOut: false, outputLimitExceeded: false, error: reason,
  });
  assert.equal(setup.mock.callCount(), 0);
});

test("returns subprocess diagnostics and after-hook overrides", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "timeout-result", {}, "");
  const error = Object.assign(new Error("timed out"), {
    stdout: "partial output", timedOut: true, outputLimitExceeded: false,
  });
  t.mock.method(FactorioInstance.prototype, "run", async (args, onSpawn) => {
    onSpawn();
    throw error;
  });
  for (const accept of [false, true]) {
    const item = new Test(folder, "timeout", "suite", {}, base, undefined,
      async (ctx) => {
        assert.equal(ctx.result.name, "timeout");
        return accept ? { passed: true } : undefined;
      });
    item.control_lua = join(folder, "control.lua");
    const result = await item.run();
    assert.deepEqual(result, {
      name: "timeout", passed: accept, ran: true, timedOut: true, outputLimitExceeded: false,
      stdout: "partial output", error,
    });
  }
});

test("parallel saves settle before hooks and cleanup, retaining all failures", async (t) => {
  for (const settingsFail of [false, true]) {
    await t.test(settingsFail ? "multiple failures" : "single failure", async (t) => {
      const { root, base } = await fixture(t);
      const folder = await testFolder(root, "suite", "parallel saves", {}, "");
      const writePaths = trackCleanrooms(t);
      await writeHooks(folder, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
export async function after(ctx) {
  assert.equal(await ctx.readScriptOutput('saved.txt'), 'finished');
  await writeFile(${JSON.stringify(join(folder, "after.txt"))}, 'checked');
}
`);
      const listError = new Error("mod list write failed");
      const settingsError = new Error("mod settings write failed");
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      let signalStarted;
      const started = new Promise((resolve) => { signalStarted = resolve; });
      let settingsStarted = false;
      let finished = false;
      let savingSettings = Promise.resolve();
      t.mock.method(ModList.prototype, "save", async () => {
        signalStarted();
        throw listError;
      });
      const save = ModSettings.prototype.save;
      t.mock.method(ModSettings.prototype, "save", function () {
        settingsStarted = true;
        savingSettings = (async () => {
          await gate;
          await save.call(this);
          await mkdir(join(writePaths[0], "script-output"));
          await writeFile(join(writePaths[0], "script-output", "saved.txt"), "finished");
          finished = true;
          if (settingsFail) throw settingsError;
        })();
        return savingSettings;
      });
      const teardown = Cleanroom.prototype.teardown;
      t.mock.method(Cleanroom.prototype, "teardown", async function () {
        assert.equal(finished, true, "cleanup must not race unfinished writes");
        await teardown.call(this);
      });
      const launch = t.mock.method(FactorioInstance.prototype, "run", async () => {});
      const collected = await collectTests(base, root);
      const run = collected.tests[0].run();
      let settled = false;
      const observed = run.then(() => { settled = true; }, () => { settled = true; });
      try {
        await started;
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(settingsStarted, true);
        assert.equal(settled, false);
        release();
        const result = await run;
        assert.equal(result.passed, false);
        if (settingsFail) {
          assert.ok(result.error instanceof AggregateError);
          assert.deepEqual(result.error.errors, [listError, settingsError]);
        } else {
          assert.equal(result.error, listError);
        }
        assert.equal(await readFile(join(folder, "after.txt"), "utf8"), "checked");
        assert.equal(launch.mock.calls.length, 0);
      } finally {
        release();
        await observed;
        await Promise.allSettled([savingSettings]);
      }
    });
  }
});

test("loads .mjs hooks once without package.json and awaits each concurrent expanded run", { timeout: 10000 }, async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "hooked saves", { save: "*.zip" });
  await writeFile(join(folder, "a.zip"), "");
  await writeFile(join(folder, "b.zip"), "");
  await writeFile(join(folder, "input.txt"), "prepared");
  await writeHooks(folder, `
import assert from 'node:assert/strict';
export const contexts = [];
export const events = [];
export let release;
const gate = new Promise((resolve) => { release = resolve; });
export async function before(context) {
  contexts.push(context);
  const id = contexts.length;
  if (contexts.length === 2) release();
  await gate;
  await context.copyFileToDataDir('input.txt', 'input-' + id + '.txt');
  events.push([id, 'before']);
}
export async function after(context) {
  assert.equal(context.result.ran, true);
  assert.equal(context.result.passed, true);
  const id = Number(context.readStdout());
  await new Promise(resolve => setImmediate(resolve));
  events.push([id, 'after']);
}
`);
  const hooksPath = join(folder, "hooks.mjs");
  const hooks = await import(pathToFileURL(hooksPath).href);
  t.after(() => hooks.release());
  const stat = fsp.stat;
  let hookLookups = 0;
  t.mock.method(fsp, "stat", async (...args) => {
    if (args[0] === hooksPath) hookLookups++;
    return stat(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const modDirs = [];
  t.mock.method(FactorioInstance.prototype, "run", async function () {
    const input = (await fsp.readdir(this.write_data_path)).find(name => /^input-\d+\.txt$/.test(name));
    const id = Number(/^input-(\d+)\.txt$/.exec(input)[1]);
    assert.equal(await readFile(join(this.write_data_path, input), "utf8"), "prepared");
    modDirs.push(this.getModsPath());
    hooks.events.push([id, "run"]);
    return { stdout: String(id) };
  });
  const collected = await collectTests(base, root);
  assert.equal(hookLookups, 1);
  await rm(hooksPath);
  const tap = await text(Readable.from(collected.runAll(2)));
  assert.equal(hookLookups, 1, "runs must use the callbacks loaded during expansion");
  assert.equal((tap.match(/^ok /gm) ?? []).length, 2, tap);
  assert.equal(hooks.contexts.length, 2);
  assert.ok(hooks.contexts.every((context) => context instanceof BeforeHookContext));
  // Inspect internal identities only to verify per-run isolation.
  assert.notEqual(hooks.contexts[0]._cleanroom, hooks.contexts[1]._cleanroom);
  for (const id of [1, 2]) {
    assert.deepEqual(hooks.events.filter(([runId]) => runId === id).map(([, event]) => event),
      ["before", "run", "after"]);
  }
  for (const directory of modDirs) {
    await assert.rejects(lstat(directory), { code: "ENOENT" });
  }
});

test("before context copies fixtures relative to the test directory", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "copy", {}, "");
  await mkdir(join(folder, "fixtures"));
  await writeFile(join(folder, "fixtures", "input.txt"), "test-local fixture");
  const cleanroom = new Cleanroom(base);
  t.after(() => cleanroom.teardown());
  await cleanroom.setup();
  const item = new Test(folder, "copy", "suite", {}, base);
  const context = new BeforeHookContext(item, cleanroom);
  await context.copyFileToDataDir(join("fixtures", "input.txt"), "copied.txt");
  assert.equal(await readFile(join(cleanroom.factorio.write_data_path, "copied.txt"), "utf8"),
    "test-local fixture");
  await assert.rejects(context.copyFileToDataDir("missing.txt", "missing.txt"), { code: "ENOENT" });
});

test("direct Test runs use constructor callbacks without loading hook files", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "injected", {}, "");
  await writeHooks(folder, "throw new Error('This module must not be loaded');");
  await writeFile(join(folder, "input.txt"), "prepared");
  const item = new Test(folder, "injected", "suite", {}, base,
    async (context) => {
      assert.ok(context instanceof BeforeHookContext);
      await context.copyFileToDataDir("input.txt");
    },
    async (context) => {
      assert.ok(context instanceof AfterHookContext);
      assert.equal(context.result.name, "injected");
      assert.equal(context.result.ran, true);
      assert.equal(context.readStdout(), "prepared");
      await writeFile(join(folder, "after.txt"), "checked");
      return { passed: false };
    });
  item.control_lua = join(folder, "control.lua");
  t.mock.method(FactorioInstance.prototype, "run", async function () {
    return { stdout: await readFile(join(this.write_data_path, "input.txt"), "utf8") };
  });
  const result = await item.run();
  assert.equal(result.name, "injected");
  assert.equal(result.passed, false);
  assert.equal(result.ran, true);
  assert.equal(result.stdout, "prepared");
  assert.match(result.error.message, /after hook marked test as failed/);
  assert.equal(await readFile(join(folder, "after.txt"), "utf8"), "checked");
});

test("normalizes stdout only when an after hook is present", async (t) => {
  const expected = "Factorio \u00e9";
  for (const [name, stdout, hasAfter] of [
    ["string", expected, true],
    ["Buffer", Buffer.from(expected), true],
    ["Uint8Array", new Uint8Array(Buffer.from(expected)), true],
    ["before only", expected, false],
  ]) {
    await t.test(name, async (t) => {
      const { root, base } = await fixture(t);
      const folder = await testFolder(root, "suite", "stdout", {}, "");
      let reads = 0;
      t.mock.method(FactorioInstance.prototype, "run", async () => ({
        get stdout() {
          reads++;
          return stdout;
        },
      }));
      const after = hasAfter ? async (ctx) => {
        const { result } = ctx;
        assert.equal(result.ran, true);
        assert.equal(result.timedOut, false);
        assert.equal(result.outputLimitExceeded, false);
        assert.equal(ctx.readStdout(), expected);
        assert.equal("output" in result, false);
      } : undefined;
      const item = new Test(folder, "stdout", "suite", {}, base, async () => {}, after);
      item.control_lua = join(folder, "control.lua");
      const result = await item.run();
      assert.equal(result.name, "stdout");
      assert.equal(result.passed, true);
      assert.equal(result.stdout, hasAfter ? expected : undefined);
      assert.equal(reads, hasAfter ? 1 : 0);
    });
  }
});

test("logfile read errors propagate without preventing cleanroom teardown", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "missing-log", {}, "");
  const writePaths = trackCleanrooms(t);
  const item = new Test(folder, "missing-log", "suite", {}, base, undefined,
    async (context) => {
      await context.readLog();
    });
  item.control_lua = join(folder, "control.lua");
  t.mock.method(FactorioInstance.prototype, "run", async () => ({ stdout: "" }));
  const result = await item.run();
  assert.equal(result.passed, false);
  assert.equal(result.ran, true);
  assert.equal(result.error.code, "ENOENT");
  await assertCleanroomsRemoved(writePaths);
});

test("after context reads UTF-8 script-output files and rejects missing files", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "output", {}, "");
  const cleanroom = new Cleanroom(base);
  t.after(() => cleanroom.teardown());
  await cleanroom.setup();
  await mkdir(join(cleanroom.factorio.write_data_path, "script-output", "nested"), { recursive: true });
  await writeFile(join(cleanroom.factorio.write_data_path, "script-output", "nested", "result.txt"), "result \u00e9");
  const ctx = new AfterHookContext(new Test(folder, "output", "suite", {}, base), cleanroom, {
    name: "output", passed: true, ran: true, timedOut: false, outputLimitExceeded: false,
  });
  assert.equal(await ctx.readScriptOutput("nested/result.txt"), "result \u00e9");
  assert.equal(ctx.readStdout(), undefined);
  await assert.rejects(ctx.readScriptOutput("missing.txt"), { code: "ENOENT" });
});
test("Factorio launcher captures stdout and failure diagnostics", async (t) => {
  for (const exitCode of [0, 7]) {
    await t.test(`exit code ${exitCode}`, async (t) => {
      const { base } = await fixture(t);
      const cleanroom = new Cleanroom(base);
      t.after(() => cleanroom.teardown());
      await cleanroom.setup();
      const args = ['literal & echo "not a shell"', "\u00e9"];
      const expectedArgs = [
        "--config", cleanroom.factorio.config_ini.path,
        ...args, "--mod-directory", cleanroom.factorio.mod_list.path,
      ];
      const stdout = JSON.stringify({ args: expectedArgs, steam: "427520" }) + "x".repeat(131072);
      const stderr = "diagnostic ".repeat(16384);
      const spawn = childProcess.spawn;
      mockSpawn(t, (binary, actualArgs, options) => spawn(binary, ["-e", `
        process.stdout.write(JSON.stringify({
          args: process.argv.slice(1), steam: process.env.SteamAppId,
        }) + 'x'.repeat(131072) + '\\n');
        process.stderr.write('diagnostic '.repeat(16384) + '\\n');
        process.exitCode = ${exitCode};
      `, "--", ...actualArgs], options));
      let launches = 0;
      const result = cleanroom.factorio.run(args, () => launches++);
      if (exitCode === 0) {
        assert.deepEqual(await result, { stdout });
      } else {
        await assert.rejects(result, (error) => {
          assert.ok(error instanceof SpawnError);
          assert.equal(error.name, "SpawnError");
          assert.match(error.message, /Command failed with exit code 7/);
          assert.equal(error.stdout, stdout);
          assert.equal(error.stderr, stderr);
          assert.equal(error.exitCode, exitCode);
          assert.equal(error.signal, undefined);
          assert.equal(error.timedOut, false);
          assert.equal(error.outputLimitExceeded, false);
          return true;
        });
      }
      assert.equal(launches, 1);
    });
  }
});

test("per-test output caps preserve bounded prefixes and allow after overrides", { timeout: 10000 }, async (t) => {
  for (const options of [
    { name: "exact UTF-8 boundary", stdout: "\u00e9".repeat(512), stderr: "", limit: 1024 },
    { name: "stdout overflow inside UTF-8 character", stdout: "\u00e9".repeat(4096), stderr: "", limit: 1025, overflow: true },
    { name: "stderr overflow", stdout: "", stderr: "b".repeat(2048), limit: 1024, overflow: true },
    { name: "combined streams overflow", stdout: "a".repeat(768), stderr: "b".repeat(768), limit: 1024, overflow: true },
    { name: "after accepts overflow", stdout: "a".repeat(2048), stderr: "", limit: 1024, overflow: true, override: true },
  ]) {
    await t.test(options.name, async (t) => {
      const { root } = await fixture(t);
      const binary = await factorioInstall(root);
      const testsRoot = join(root, "tests");
      const folder = await testFolder(testsRoot, "suite", "capture", { maxOutputBytes: options.limit }, "");
      const writePaths = trackCleanrooms(t);
      await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
export async function after(ctx) {
  const { result } = ctx;
  await writeFile(${JSON.stringify(join(folder, "result.json"))}, JSON.stringify({
    passed: result.passed, ran: result.ran, timedOut: result.timedOut,
    outputLimitExceeded: result.outputLimitExceeded, stdout: ctx.readStdout(),
    stderr: result.error?.stderr ?? '', message: result.error?.message,
    errorLimitExceeded: result.error?.outputLimitExceeded,
  }));
  ${options.override ? "return { passed: true };" : ""}
}
`);
      const nativeSpawn = childProcess.spawn;
      let child;
      mockSpawn(t, (file, args, spawnOptions) => {
        child = nativeSpawn(process.execPath, ["-e", `
          process.stdout.write(${JSON.stringify(options.stdout)});
          process.stderr.write(${JSON.stringify(options.stderr)});
          ${options.overflow ? "setTimeout(() => process.exit(0), 5000);" : ""}
        `], spawnOptions);
        return child;
      });
      const tap = await text(factr({
        testsPath: testsRoot, factorioPath: binary, timeout: 2000,
      }).tap);
      const report = JSON.parse(await readFile(join(folder, "result.json"), "utf8"));
      assert.equal(report.ran, true);
      assert.equal(report.timedOut, false);
      assert.equal(report.outputLimitExceeded, Boolean(options.overflow));
      assert.equal(report.passed, !options.overflow);
      assert.match(tap, options.overflow && !options.override ? /^not ok 1 /m : /^ok 1 /m);
      assert.ok(Buffer.byteLength(report.stdout) + Buffer.byteLength(report.stderr) <= options.limit);
      assert.doesNotMatch(report.stdout + report.stderr, /\ufffd/);
      assert.ok(options.stdout.startsWith(report.stdout));
      assert.ok(options.stderr.startsWith(report.stderr));
      if (options.overflow) {
        assert.equal(report.errorLimitExceeded, true);
        assert.match(report.message, new RegExp(`exceeded ${options.limit} bytes on (stdout|stderr)`));
        assert.equal(Buffer.byteLength(report.stdout) + Buffer.byteLength(report.stderr),
          options.name.includes("UTF-8") ? 1024 : options.limit);
        if (options.name.includes("combined")) {
          assert.ok(report.stdout.length > 0 && report.stderr.length > 0);
        }
      } else {
        assert.equal(report.stdout, options.stdout);
      }
      assert.ok(child.exitCode !== null || child.signalCode !== null);
      await assertCleanroomsRemoved(writePaths);
    });
  }
});

test("default capture cap is 16 MiB and can be raised", { timeout: 10000 }, async (t) => {
  const size = 16 * 1024 * 1024 + 1;
  const args = ["-e", `process.stdout.write('x'.repeat(${size}));`];
  await assert.rejects(spawnCaptured(process.execPath, args), error => {
    assert.ok(error instanceof SpawnError);
    assert.equal(error.outputLimitExceeded, true);
    assert.equal(error.timedOut, false);
    assert.equal(error.stdout.length, size - 1);
    assert.equal(error.stderr, "");
    assert.match(error.message, /exceeded 16777216 bytes on stdout/);
    return true;
  });
  const result = await spawnCaptured(process.execPath, args, undefined, undefined, undefined, undefined, size);
  assert.equal(result.stdout.length, size);
});

test("SpawnError retains its immediate cause", () => {
  const nested = new Error("nested");
  const cause = Object.assign(new Error("underlying"), { cause: nested, code: "EXAMPLE" });
  const error = new SpawnError("spawn failed", {
    stdout: "", stderr: "", exitCode: undefined, signal: undefined,
    timedOut: false, outputLimitExceeded: false,
  }, cause);
  assert.equal(error.cause, cause);
  assert.equal(error.cause.cause, nested);
  assert.equal(error.code, "EXAMPLE");
});

test("subprocess timeout and cancellation expose SpawnError diagnostics", { timeout: 10000 }, async () => {
  const args = ["-e", "setInterval(() => {}, 1000)"];
  await assert.rejects(spawnCaptured(process.execPath, args, undefined, undefined, 200), error => {
    assert.ok(error instanceof SpawnError);
    assert.match(error.message, /Command timed out after 200 milliseconds/);
    assert.equal(error.timedOut, true);
    assert.equal(error.outputLimitExceeded, false);
    return true;
  });

  const controller = new AbortController();
  const reason = new Error("cancelled by test");
  await assert.rejects(
    spawnCaptured(process.execPath, args, undefined, () => controller.abort(reason), undefined, controller.signal),
    error => {
      assert.ok(error instanceof SpawnError);
      assert.match(error.message, /Command cancelled/);
      assert.match(error.cause.message, /Command cancelled/);
      assert.equal(error.cause.reason, reason);
      assert.equal(error.timedOut, false);
      return true;
    },
  );
});

test("API subprocess timeouts preserve output, run hooks, and permit overrides", { timeout: 10000 }, async (t) => {
  for (const mode of ["timeout", "override", "unlimited"]) {
    await t.test(mode, async (t) => {
      const { root } = await fixture(t);
      const binary = await factorioInstall(root);
      const testsRoot = join(root, "tests");
      const folder = await testFolder(testsRoot, "suite", "timeout", {}, "");
      const writePaths = trackCleanrooms(t);
      await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
export async function before() {
  await new Promise(resolve => setTimeout(resolve, 600));
}
export async function after(ctx) {
  const { result } = ctx;
  await new Promise(resolve => setTimeout(resolve, 600));
  await writeFile(${JSON.stringify(join(folder, "result.json"))}, JSON.stringify({
    ...result,
    stdout: ctx.readStdout(),
    error: result.error && {
      message: result.error.message, stderr: result.error.stderr,
      timedOut: result.error.timedOut,
    },
  }));
  ${mode === "override" ? "return { passed: true };" : ""}
}
`);
      const nativeSpawn = childProcess.spawn;
      let child;
      let started;
      mockSpawn(t, (file, args, options) => {
        started = Date.now();
        child = nativeSpawn(process.execPath, ["-e", `
          process.stdout.write('before timeout\\n');
          process.stderr.write('timeout diagnostic\\n');
          process.on('SIGTERM', () => {});
          setTimeout(() => process.exit(0), ${mode === "unlimited" ? 700 : 5000});
        `], options);
        return child;
      });
      const tap = await text(factr({
        testsPath: testsRoot, factorioPath: binary,
        ...(mode === "unlimited" ? {} : { timeout: 500 }),
      }).tap);
      const elapsed = Date.now() - started;
      const result = JSON.parse(await readFile(join(folder, "result.json"), "utf8"));
      assert.equal(result.ran, true);
      assert.equal(result.timedOut, mode !== "unlimited");
      assert.equal(result.passed, mode === "unlimited");
      assert.equal(result.stdout, "before timeout");
      assert.match(tap, mode === "timeout" ? /^not ok 1 /m : /^ok 1 /m);
      if (mode !== "unlimited") {
        assert.match(result.error.message, /timed out after 500 milliseconds/);
        assert.equal(result.error.stderr, "timeout diagnostic");
        assert.equal(result.error.timedOut, true);
        assert.ok(elapsed >= 500, `terminated too early: ${elapsed}ms`);
        assert.ok(elapsed < 4000, `subprocess did not terminate promptly: ${elapsed}ms`);
      }
      assert.ok(child.exitCode !== null || child.signalCode !== null);
      await assertCleanroomsRemoved(writePaths);
    });
  }
});

test("API cancellation kills active children and does not schedule queued tests", { timeout: 10000 }, async (t) => {
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  const testsRoot = join(root, "tests");
  const controller = new AbortController();
  const writePaths = trackCleanrooms(t);
  for (const name of ["a", "b", "c"]) {
    const folder = await testFolder(testsRoot, "suite", name, {}, "");
    await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
export async function after(ctx) {
  const { result } = ctx;
  await writeFile(${JSON.stringify(join(folder, "result.json"))}, JSON.stringify({
    passed: result.passed, ran: result.ran, timedOut: result.timedOut,
    stdout: ctx.readStdout(),
  }));
  return { passed: true };
}
`);
  }
  const nativeSpawn = childProcess.spawn;
  const children = [];
  let ready = 0;
  mockSpawn(t, (file, args, options) => {
    const child = nativeSpawn(process.execPath, ["-e", `
      process.stdout.write('ready\\n');
      setTimeout(() => process.exit(0), 5000);
    `], options);
    children.push(child);
    child.stdout.once("data", () => {
      if (++ready === 2) controller.abort(new Error("cancel test run"));
    });
    return child;
  });
  await assert.rejects(text(factr({
    testsPath: testsRoot, factorioPath: binary, jobs: 2, signal: controller.signal,
  }).tap), /cancel test run/);
  assert.equal(children.length, 2);
  for (const child of children) assert.ok(child.exitCode !== null || child.signalCode !== null);
  for (const name of ["a", "b"]) {
    const report = JSON.parse(await readFile(join(testsRoot, "suite", name, "result.json"), "utf8"));
    assert.equal(report.ran, true);
    assert.equal(report.passed, false);
    assert.equal(report.timedOut, false);
    assert.equal(report.stdout, "ready");
  }
  await assertCleanroomsRemoved(writePaths);
  await assert.rejects(lstat(join(testsRoot, "suite", "c", "result.json")), { code: "ENOENT" });
});

test("cancelling one API run leaves concurrent runs and process signal handlers alone", { timeout: 10000 }, async (t) => {
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  const testsRoot = join(root, "tests");
  const writePaths = trackCleanrooms(t);
  await testFolder(testsRoot, "suite", "cancel", { arg: "cancel" }, "");
  await testFolder(testsRoot, "suite", "keep", { arg: "keep" }, "");
  const controller = new AbortController();
  const listeners = ["SIGINT", "SIGTERM"].map(signal => process.listenerCount(signal));
  const nativeSpawn = childProcess.spawn;
  const children = new Map();
  mockSpawn(t, (file, args, options) => {
    const name = args[args.indexOf("--test-arg") + 1];
    const child = nativeSpawn(process.execPath, ["-e", `
      process.stdout.write('ready\\n');
      setTimeout(() => process.exit(0), ${name === "keep" ? 500 : 5000});
    `], options);
    children.set(name, child);
    if (name === "cancel") child.stdout.once("data", () => controller.abort(new Error("cancel only one")));
    return child;
  });
  const results = await Promise.allSettled([
    text(factr({
      testsPath: testsRoot, factorioPath: binary,
      testsFilter: "suite/cancel", signal: controller.signal,
    }).tap),
    text(factr({
      testsPath: testsRoot, factorioPath: binary, testsFilter: "suite/keep",
    }).tap),
  ]);
  assert.equal(results[0].status, "rejected");
  assert.match(results[0].reason.message, /cancel only one/);
  assert.equal(results[1].status, "fulfilled");
  assert.match(results[1].value, /^ok 1 - suite\/keep$/m);
  assert.equal(children.get("keep").exitCode, 0);
  assert.ok(children.get("cancel").exitCode !== null || children.get("cancel").signalCode !== null);
  assert.deepEqual(["SIGINT", "SIGTERM"].map(signal => process.listenerCount(signal)), listeners);
  await assertCleanroomsRemoved(writePaths);
});

test("breaking or destroying the TAP stream cancels an in-flight subprocess and awaits cleanup", { timeout: 10000 }, async (t) => {
  for (const mode of ["break", "destroy"]) {
    await t.test(mode, async (t) => {
      const { root } = await fixture(t);
      const binary = await factorioInstall(root);
      const testsRoot = join(root, "tests");
      const writePaths = trackCleanrooms(t);
      for (const name of ["fast", "slow"]) {
        const folder = await testFolder(testsRoot, "suite", name, { arg: name }, "");
        await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
export async function after(ctx) {
  const { result } = ctx;
  await writeFile(${JSON.stringify(join(folder, "result.json"))}, JSON.stringify({
    passed: result.passed, ran: result.ran,
  }));
}
`);
      }
      const nativeSpawn = childProcess.spawn;
      const children = [];
      mockSpawn(t, (file, args, options) => {
        const fast = args[args.indexOf("--test-arg") + 1] === "fast";
        const child = nativeSpawn(process.execPath, ["-e", `
          setTimeout(() => process.exit(0), ${fast ? 300 : 5000});
        `], options);
        children.push(child);
        return child;
      });
      const { tap } = factr({ testsPath: testsRoot, factorioPath: binary, jobs: 2 });
      const closed = new Promise(resolve => tap.once("close", resolve));
      tap.on("error", () => {});
      let output = "";
      for await (const chunk of tap) {
        output += chunk.toString();
        if (output.includes("suite/fast")) {
          if (mode === "destroy") tap.destroy();
          break;
        }
      }
      await closed;
      assert.equal(children.length, 2);
      for (const child of children) assert.ok(child.exitCode !== null || child.signalCode !== null);
      for (const name of ["fast", "slow"]) {
        const report = JSON.parse(await readFile(join(testsRoot, "suite", name, "result.json"), "utf8"));
        assert.equal(report.ran, true);
        assert.equal(report.passed, name === "fast");
      }
      await assertCleanroomsRemoved(writePaths);
    });
  }
});

test("cancellation before launch never spawns Factorio and still cleans up prepared runs", async (t) => {
  const { root, base } = await fixture(t);
  const folder = await testFolder(root, "suite", "cancel", {}, "");
  const controller = new AbortController();
  let result;
  const writePaths = trackCleanrooms(t);
  const item = new Test(folder, "cancel", "suite", {}, base,
    async () => controller.abort(new Error("cancel before launch")),
    async context => {
      result = context.result;
      return { passed: true };
    });
  item.control_lua = join(folder, "control.lua");
  const run = t.mock.method(FactorioInstance.prototype, "run", async () => ({ stdout: "" }));
  const cancelledResult = await item.run(undefined, controller.signal);
  assert.equal(cancelledResult.passed, false);
  assert.equal(cancelledResult.ran, false);
  assert.match(cancelledResult.error.message, /cancel before launch/);
  assert.equal(run.mock.calls.length, 0);
  assert.equal(result.ran, false);
  assert.equal(result.timedOut, false);
  await assertCleanroomsRemoved(writePaths);
  const cancelled = new AbortController();
  cancelled.abort(new Error("already cancelled"));
  await assert.rejects(text(factr({
    testsPath: root, factorioPath: base.binary_path, signal: cancelled.signal,
  }).tap), /already cancelled/);
});

test("CLI signals cancel children, stop scheduling, and retain cancellation exit status", { timeout: 30000 }, async (t) => {
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  const testsRoot = join(root, "tests");
  for (const name of ["a", "b", "c"]) {
    const folder = await testFolder(testsRoot, "suite", name, {}, "");
    await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
export async function after(ctx) {
  const { result } = ctx;
  await writeFile(${JSON.stringify(join(folder, "result.json"))}, JSON.stringify({
    ran: result.ran, passed: result.passed,
  }));
  return { passed: true };
}
`);
  }
  const preload = join(root, "signals.mjs");
  await writeFile(preload, `
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
import { Cleanroom } from ${JSON.stringify(new URL("../dist/cleanroom.js", import.meta.url).href)};
const writePaths = [];
const setup = Cleanroom.prototype.setup;
Cleanroom.prototype.setup = async function () {
  await setup.call(this);
  writePaths.push(this.factorio.write_data_path);
};
const nativeSpawn = childProcess.spawn;
let ready = 0, launched = 0, closed = 0;
childProcess.spawn = (file, args, options) => {
  launched++;
  const child = nativeSpawn(process.execPath, ['-e',
    "process.stdout.write('ready\\\\n'); setTimeout(() => process.exit(0), 5000);"], options);
  child.once('close', () => closed++);
  child.stdout.once('data', () => {
    if (++ready === 2) {
      process.emit(process.env.FACTR_CANCEL_SIGNAL);
      process.emit(process.env.FACTR_CANCEL_SIGNAL);
    }
  });
  return child;
};
syncBuiltinESMExports();
process.on('exit', () => writeFileSync(process.env.FACTR_CANCEL_REPORT,
  JSON.stringify({ launched, closed, writePaths })));
`);
  const signals = [["SIGINT", 130], ["SIGTERM", 143]];
  if (process.platform === "win32") signals.push(["SIGBREAK", 149]);
  for (const [signal, status, format] of signals.flatMap(([signal, status]) =>
    ["tap", "spec"].map(format => [signal, status, format]))) {
    const reportPath = join(root, signal + "-" + format + ".json");
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(preload).href,
      fileURLToPath(new URL("../dist/cli.js", import.meta.url)),
      "--tests-path", testsRoot, "--factorio-path", binary, "--jobs", "2", "--output", format,
    ], {
      encoding: "utf8", timeout: 10000,
      env: { ...process.env, FACTR_CANCEL_SIGNAL: signal, FACTR_CANCEL_REPORT: reportPath },
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp("cancelled by " + signal));
    const { writePaths, ...counts } = JSON.parse(await readFile(reportPath, "utf8"));
    assert.deepEqual(counts, { launched: 2, closed: 2 });
    for (const name of ["a", "b"]) {
      const report = JSON.parse(await readFile(join(testsRoot, "suite", name, "result.json"), "utf8"));
      assert.equal(report.ran, true);
      assert.equal(report.passed, false);
    }
    await assertCleanroomsRemoved(writePaths);
    await assert.rejects(lstat(join(testsRoot, "suite", "c", "result.json")), { code: "ENOENT" });
  }
});

test("ran distinguishes spawn failures from signal termination even when after accepts the failure", { timeout: 10000 }, async (t) => {
  for (const terminated of [false, true]) {
    await t.test(terminated ? "terminated by signal" : "missing executable", async (t) => {
      const { root, base } = await fixture(t);
      base.binary_path = join(root, "missing-factorio.exe");
      const folder = await testFolder(root, "suite", "launch", {}, "");
      if (terminated) {
        const spawn = childProcess.spawn;
        mockSpawn(t, (binary, args, options) => {
          const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options);
          child.once("spawn", () => child.kill("SIGTERM"));
          return child;
        });
      }
      let result;
      const writePaths = trackCleanrooms(t);
      const item = new Test(folder, "launch", "suite", {}, base, undefined,
        async (context) => {
          result = context.result;
          return { passed: true };
        });
      item.control_lua = join(folder, "control.lua");
      const finalResult = await item.run();
      assert.equal(result.ran, terminated);
      assert.equal(result.timedOut, false);
      assert.equal(result.passed, false);
      assert.equal(finalResult.passed, true);
      assert.equal(finalResult.error, result.error);
      assert.ok(result.error instanceof SpawnError);
      if (terminated) assert.equal(result.error.signal, "SIGTERM");
      else {
        assert.equal(result.error.code, "ENOENT");
        assert.equal(result.error.cause.code, "ENOENT");
      }
      await assertCleanroomsRemoved(writePaths);
    });
  }
});

test("loads .mjs hooks beneath a CommonJS package", async (t) => {
  const { root, base } = await fixture(t);
  await writeFile(join(root, "package.json"), '{"type":"commonjs"}');
  const folder = await testFolder(root, "suite", "hooked", {}, "");
  await writeFile(join(folder, "fixture.txt"), "ready");
  await writeHooks(folder, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
export async function before(ctx) {
  await ctx.copyFileToDataDir('fixture.txt', 'fixture.txt');
}
export async function after(ctx) {
  assert.equal(ctx.result.passed, true);
  assert.equal(ctx.readStdout(), 'ready');
  await writeFile(${JSON.stringify(join(folder, "after.txt"))}, 'checked');
}
`);
  t.mock.method(FactorioInstance.prototype, "run", async function () {
    return { stdout: await readFile(join(this.write_data_path, "fixture.txt"), "utf8") };
  });
  const collected = await collectTests(base, root);
  const tap = await text(Readable.from(collected.runAll(1)));
  assert.match(tap, /^ok 1 - suite\/hooked$/m);
  assert.equal(await readFile(join(folder, "after.txt"), "utf8"), "checked");
});

test("hooks can override Factorio results but cannot hide hook or cleanup errors", async (t) => {
  for (const options of [
    { name: "before only", beforeOnly: true },
    { name: "after only", afterOnly: true },
    { name: "explicit failure", override: "{ passed: false }", diagnostic: /after hook marked test as failed/ },
    { name: "Factorio failure", factorioFails: true, diagnostic: /Command failed with exit code 1/ },
    { name: "Factorio failure with binary stdout", factorioFails: true, binaryStdout: true, diagnostic: /Command failed with exit code 1/ },
    { name: "expected Factorio failure", factorioFails: true, override: "{ passed: true }" },
    { name: "after assertion", afterFails: true, diagnostic: /after failed/ },
    { name: "both failures", factorioFails: true, afterFails: true, diagnostic: /Test failed and after hook also failed/ },
    { name: "invalid override", override: "true", diagnostic: /after must return/ },
    { name: "before failure", beforeFails: true, override: "{ passed: true }", diagnostic: /before failed/ },
    { name: "preparation failure", preparationFails: true, override: "{ passed: true }", diagnostic: /Cannot override cleanroom path setting/ },
    { name: "cleanup failure", factorioFails: true, override: "{ passed: true }", teardownFails: true, diagnostic: /teardown failed/ },
  ]) {
    await t.test(options.name, async (t) => {
      const { root, base } = await fixture(t);
      const spec = options.preparationFails ? { configIni: { path: { "write-data": root } } } : {};
      const folder = await testFolder(root, "suite", "hooked", spec, "");
      const writePaths = trackCleanrooms(t);
      await writeHooks(folder, `
import { writeFile } from 'node:fs/promises';
${options.afterOnly ? "" : `export async function before() {
  ${options.beforeFails ? "throw new Error('before failed');" : ""}
}`}
${options.beforeOnly ? "" : `export async function after(ctx) {
  const { result } = ctx;
  await writeFile(${JSON.stringify(join(folder, "after.json"))}, JSON.stringify({
    passed: result.passed,
    ran: result.ran,
    timedOut: result.timedOut,
    stdout: ctx.readStdout(),
    outputPresent: 'output' in result,
    error: result.error && { message: result.error.message, exitCode: result.error.exitCode, stdout: result.error.stdout },
  }));
  ${options.afterFails ? "throw new Error('after failed');" : `return ${options.override ?? "undefined"};`}
}`}
`);
      let launches = 0;
      let modDir;
      t.mock.method(FactorioInstance.prototype, "run", async function (args, onSpawn) {
        launches++;
        modDir = args[args.indexOf("--mod-directory") + 1];
        onSpawn?.();
        const stdout = options.binaryStdout ? new Uint8Array(Buffer.from("Factorio output")) : "Factorio output";
        if (options.factorioFails) {
          throw Object.assign(new Error("Command failed with exit code 1"), { stdout, exitCode: 1 });
        }
        return { stdout };
      });
      if (options.teardownFails) {
        const teardown = Cleanroom.prototype.teardown;
        t.mock.method(Cleanroom.prototype, "teardown", async function () {
          await teardown.call(this);
          throw new Error("teardown failed");
        });
      }
      const collected = await collectTests(base, root);
      const tap = await text(Readable.from(collected.runAll(1)));
      assert.match(tap, options.diagnostic ? /^not ok 1 /m : /^ok 1 /m);
      if (options.diagnostic) assert.match(tap, options.diagnostic);
      assert.equal(launches, options.beforeFails || options.preparationFails ? 0 : 1);
      if (!options.beforeOnly) {
        const result = JSON.parse(await readFile(join(folder, "after.json"), "utf8"));
        assert.equal(result.passed, !(options.factorioFails || options.beforeFails || options.preparationFails));
        assert.equal(result.ran, !(options.beforeFails || options.preparationFails));
        assert.equal(result.timedOut, false);
        assert.equal(result.outputPresent, false);
        assert.equal(result.stdout, options.beforeFails || options.preparationFails ? undefined : "Factorio output");
        if (options.factorioFails) {
          assert.equal(result.error.exitCode, 1);
          if (!options.binaryStdout) assert.equal(result.error.stdout, "Factorio output");
        }
      }
      await assertCleanroomsRemoved(writePaths);
      if (modDir) await assert.rejects(lstat(modDir), { code: "ENOENT" });
      if (options.factorioFails && options.afterFails) {
        assert.match(tap, /Command failed with exit code 1/);
        assert.match(tap, /after failed/);
      }
    });
  }
});

test("after hooks can replace test results without hiding non-Factorio failures", async (t) => {
  for (const options of [
    { name: "replace failed Factorio run", factorioFails: true, suppressParent: true,
      override: "{ replaceWith: [pass, { ...pass, name: 'child/fail', passed: false, error: new Error('child failed') }] }",
      lines: [/^ok 1 - child\/pass$/m, /^not ok 2 - child\/fail$/m, /child failed/, /\n1\.\.2\n$/] },
    { name: "accept failed Factorio run", factorioFails: true, suppressParent: true,
      override: "{ replaceWith: [pass] }", lines: [/^ok 1 - child\/pass$/m, /\n1\.\.1\n$/] },
    { name: "replace with passed override", override: "{ passed: false, replaceWith: [pass] }",
      lines: [/^ok 1 - child\/pass$/m, /\n1\.\.1\n$/] },
    { name: "before failure", beforeFails: true, override: "{ replaceWith: [pass] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /before failed/] },
    { name: "cleanup failure", teardownFails: true, override: "{ replaceWith: [pass] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /teardown failed/] },
    { name: "empty replacement", override: "{ replaceWith: [] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /replacement must be a non-empty array/] },
    { name: "malformed replacement", override: "{ replaceWith: [{ ...pass, passed: 'false' }] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /Invalid replacement test result/] },
    { name: "malformed replacement after Factorio failure", factorioFails: true,
      override: "{ replaceWith: [{ ...pass, passed: 'false' }] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /Factorio failed/, /Invalid replacement test result/] },
    { name: "invalid passed with replacement", override: "{ passed: 'yes', replaceWith: [pass] }",
      lines: [/^not ok 1 - suite\/hooked$/m, /after must return/] },
    { name: "circular replacement", circular: true,
      lines: [/^not ok 1 - suite\/hooked$/m, /Circular test result replacement/] },
  ]) {
    await t.test(options.name, async (t) => {
      const { root, base } = await fixture(t);
      const folder = await testFolder(root, "suite", "hooked", {}, "");
      const writePaths = trackCleanrooms(t);
      await writeHooks(folder, `
export async function before() {
  ${options.beforeFails ? "throw new Error('before failed');" : ""}
}
export async function after(ctx) {
  const pass = { ...ctx.result, name: 'child/pass', passed: true };
  ${options.circular ? "pass.replaceWith = [pass]; return { replaceWith: [pass] };" : `return ${options.override};`}
}
`);
      t.mock.method(FactorioInstance.prototype, "run", async (args, onSpawn) => {
        onSpawn();
        if (options.factorioFails) throw new Error("Factorio failed");
        return { stdout: "" };
      });
      if (options.teardownFails) {
        const teardown = Cleanroom.prototype.teardown;
        t.mock.method(Cleanroom.prototype, "teardown", async function () {
          await teardown.call(this);
          throw new Error("teardown failed");
        });
      }
      const collected = await collectTests(base, root);
      if (options.name === "accept failed Factorio run") {
        const result = await collected.tests[0].run();
        assert.equal(result.passed, false);
        assert.equal(result.error.message, "Factorio failed");
        assert.equal(result.replaceWith[0].name, "child/pass");
        assert.equal(result.replaceWith[0].passed, true);
      }
      const tap = await text(Readable.from(collected.runAll(1)));
      for (const line of options.lines) assert.match(tap, line);
      if (options.beforeFails || options.teardownFails) {
        assert.doesNotMatch(tap, /child\/pass/);
      }
      if (options.suppressParent) {
        assert.doesNotMatch(tap, /Factorio failed|^(?:not )?ok \d+ - suite\/hooked$/m);
      }
      await assertCleanroomsRemoved(writePaths);
    });
  }
});

test("CLI exit status follows replacement results from after hooks", async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  const folder = await testFolder(testsRoot, "suite", "hooked", {}, "");
  const binary = await factorioInstall(root);
  await writeHooks(folder, `
export async function after(ctx) {
  const failed = process.env.FACTR_CHILD_FAIL === '1';
  return { replaceWith: [
    { ...ctx.result, name: 'child/first', passed: true },
    { ...ctx.result, name: 'child/second', passed: !failed, error: failed ? new Error('child failed') : undefined },
  ] };
}
`);
  const preload = join(root, "mock-factorio.mjs");
  await writeFile(preload, `
import { FactorioInstance } from ${JSON.stringify(new URL("../dist/factorio/factorio-instance.js", import.meta.url).href)};
FactorioInstance.prototype.run = async function (args, onSpawn) {
  onSpawn?.();
  return { stdout: '' };
};
`);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  for (const format of ["tap", "spec"]) {
    for (const failed of [false, true]) {
      const result = spawnSync(process.execPath, [
        "--import", pathToFileURL(preload).href, cli,
        "--factorio-path", binary, "--tests-path", testsRoot, "--output", format,
      ], {
        encoding: "utf8", timeout: 15000,
        env: { ...process.env, FACTR_CHILD_FAIL: failed ? "1" : "0" },
      });
      assert.ifError(result.error);
      assert.equal(result.status, failed ? 1 : 0, result.stdout + result.stderr);
      assert.match(result.stdout, /child\/first/);
      assert.match(result.stdout, /child\/second/);
      if (format === "tap") assert.match(result.stdout, /\n1\.\.2\n$/);
      else assert.match(result.stdout, /total:\s+2/);
      assert.equal(result.stderr, "");
    }
  }
});

test("CLI fails when FUnit reports a Lua error alongside a passing test", async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  const folder = await testFolder(testsRoot, "suite", "funit", {}, "");
  const binary = await factorioInstall(root);
  await writeHooks(folder, "export async function after(ctx) { return ctx.toFUnitTests(); }");
  const preload = join(root, "mock-funit.mjs");
  await writeFile(preload, `
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FactorioInstance } from ${JSON.stringify(new URL("../dist/factorio/factorio-instance.js", import.meta.url).href)};
FactorioInstance.prototype.run = async function (args, onSpawn) {
  onSpawn?.();
  const output = join(this.write_data_path, 'script-output');
  await mkdir(output);
  await writeFile(join(output, 'funit-report-suite.json'), JSON.stringify({
    results: { tests: [
      { name: 'passed', status: 'passed' },
      { name: 'lua error', status: 'error', message: 'Lua exception', trace: 'test.lua:42' },
    ] },
  }));
  throw new Error('Factorio failed');
};
`);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  for (const format of ["tap", "spec"]) {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(preload).href, cli,
      "--factorio-path", binary, "--tests-path", testsRoot, "--output", format,
    ], { encoding: "utf8", timeout: 15000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /funit-report-suite\.json\/passed/);
    assert.match(result.stdout, /funit-report-suite\.json\/lua error/);
    assert.match(result.stdout, /Lua exception/);
    assert.match(result.stdout, /test\.lua:42/);
    assert.equal(result.stderr, "");
  }
});

test("FUnit hook preserves Factorio failures and rejects missing or invalid reports", async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  const folder = await testFolder(testsRoot, "suite", "funit", {}, "");
  const binary = await factorioInstall(root);
  await writeHooks(folder, "export async function after(ctx) { return ctx.toFUnitTests(); }");
  const preload = join(root, "mock-funit.mjs");
  await writeFile(preload, `
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FactorioInstance } from ${JSON.stringify(new URL("../dist/factorio/factorio-instance.js", import.meta.url).href)};
FactorioInstance.prototype.run = async function (args, onSpawn) {
  onSpawn?.();
  const mode = process.env.FACTR_FUNIT_MODE;
  const output = join(this.write_data_path, 'script-output');
  if (!mode.endsWith('no-directory')) {
    await mkdir(output);
    if (!mode.endsWith('no-report')) {
      const contents = mode.endsWith('invalid') ? '{' : JSON.stringify({
        results: { tests: mode.endsWith('empty') ? [] : [{ name: 'passed', status: 'passed' }] },
      });
      await writeFile(join(output, 'funit-report-suite.json'), contents);
    }
  }
  if (mode.startsWith('failed')) {
    throw Object.assign(new Error('Factorio process failed'), { timedOut: true, stdout: 'captured output' });
  }
  return { stdout: '' };
};
`);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  for (const mode of [
    "success-report", "failed-report", "failed-no-directory", "failed-no-report",
    "failed-empty", "failed-invalid", "success-no-directory", "success-no-report",
    "success-empty", "success-invalid",
  ]) {
    await t.test(mode, async () => {
      for (const format of ["tap", "spec"]) {
        const result = spawnSync(process.execPath, [
          "--import", pathToFileURL(preload).href, cli,
          "--factorio-path", binary, "--tests-path", testsRoot, "--output", format,
        ], {
          encoding: "utf8", timeout: 15000,
          env: { ...process.env, FACTR_FUNIT_MODE: mode },
        });
        assert.ifError(result.error);
        assert.equal(result.status, mode === "success-report" ? 0 : 1, result.stdout + result.stderr);
        assert.equal(result.stderr, "");
        if (mode === "success-report" || mode === "failed-report") {
          assert.match(result.stdout, /funit-report-suite\.json\/passed/);
        }
        if (mode.startsWith("failed")) {
          assert.match(result.stdout, /Factorio process failed/);
          assert.match(result.stdout, /timedOut/);
          assert.match(result.stdout, /captured output/);
        }
        if (mode.endsWith("invalid")) assert.match(result.stdout, /Failed to decode funit output/);
        if (mode.startsWith("success") && (mode.endsWith("empty") || mode.endsWith("no-report"))) {
          assert.match(result.stdout, /FUnit reports contain no test results/);
        }
        if (format === "tap") {
          if (mode === "failed-report") {
            assert.match(result.stdout, /^not ok 1 - suite\/funit$/m);
            assert.match(result.stdout, /^ok 2 - suite\/funit\/funit-report-suite\.json\/passed$/m);
            assert.match(result.stdout, /\n1\.\.2\n$/);
          } else {
            assert.match(result.stdout, /\n1\.\.1\n$/);
          }
        }
      }
    });
  }
});

test("reports invalid hook modules rather than ignoring them", async (t) => {
  const { root, base } = await fixture(t);
  const invalid = await testFolder(root, "suite", "invalid export", {}, "");
  await writeHooks(invalid, "export const before = 42;");
  const missing = await testFolder(root, "suite", "missing import", {}, "");
  await writeHooks(missing, "import './missing.js';");
  const directory = await testFolder(root, "suite", "not a file", {}, "");
  await mkdir(join(directory, "hooks.mjs"));
  const run = t.mock.method(FactorioInstance.prototype, "run", async () => {});
  const collected = await collectTests(base, root);
  const tap = await text(Readable.from(collected.runAll(2)));
  assert.equal((tap.match(/^not ok /gm) ?? []).length, 3);
  assert.match(tap, /before must be a function/);
  assert.match(tap, /missing\.js/);
  assert.match(tap, /Not a file/);
  assert.equal(run.mock.calls.length, 0);
});

test("CLI runs tests in-process with a shared concurrency limit", async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "first-suite", "failure", { arg: "fail" }, "");
  await testFolder(testsRoot, "second-suite", "passing", {}, "");
  const saves = await testFolder(testsRoot, "second-suite", "saves", { save: "*.zip" });
  await writeFile(join(saves, "a.zip"), "");
  await writeFile(join(saves, "b.zip"), "");
  const mod = join(root, "mods", "example");
  await mkdir(join(mod, "scenarios", "alpha"), { recursive: true });
  await mkdir(join(mod, "scenarios", "beta"), { recursive: true });
  await writeFile(join(mod, "info.json"), '{"name":"example","version":"1.0.0"}');
  await testFolder(testsRoot, "scenario-suite", "scenarios", { scenario: "example/*" });

  const binary = await factorioInstall(root);

  const preload = join(root, "mock-factorio.mjs");
  await writeFile(preload, `
import { writeFileSync } from 'node:fs';
import { FactorioInstance } from ${JSON.stringify(new URL("../dist/factorio/factorio-instance.js", import.meta.url).href)};
let active = 0, maximum = 0, completed = 0;
const timeouts = [];
let release;
const gate = new Promise((resolve) => { release = resolve; });
process.on('exit', () => writeFileSync(process.env.FACTR_MOCK_LOG, JSON.stringify({
  pid: process.pid, maximum, completed, timeouts,
})));
FactorioInstance.prototype.run = async function (args, onSpawn, timeout) {
  timeouts.push(timeout);
  active++;
  maximum = Math.max(maximum, active);
  if (active >= Number(process.env.FACTR_EXPECTED_PEAK)) release();
  try {
    await Promise.race([
      gate,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Tests did not overlap')), 3000);
        timer.unref();
      }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (args[args.indexOf('--test-arg') + 1] === 'fail') throw new Error('mock Factorio failure');
    if (args[args.indexOf('--test-scenario') + 1] === 'example/beta') throw new Error('mock scenario failure');
  } finally {
    active--;
    completed++;
  }
};
`);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const log = join(root, "mock-log.json");
  for (const [option, expected] of [
    [[], 2],
    [["--jobs", "1"], 1],
    [["--jobs", "3"], 3],
    [["--jobs", "cores"], Math.min(availableParallelism(), 6)],
    [["--output", "tap"], 2],
    [["--timeout", "1000"], 2],
  ]) {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(preload).href, cli, "--factorio-path", binary, "--tests-path", testsRoot, ...option,
    ], {
      encoding: "utf8", timeout: 15000,
      env: { ...process.env, FACTR_MOCK_LOG: log, FACTR_EXPECTED_PEAK: String(expected) },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /mock Factorio failure/, result.stderr);
    if (option.includes("tap")) {
      assert.match(result.stdout, /^TAP version 13\n/);
      assert.match(result.stdout, /\n1\.\.6\n$/);
      assert.equal((result.stdout.match(/^ok /gm) ?? []).length, 4);
      assert.equal((result.stdout.match(/^not ok /gm) ?? []).length, 2);
      assert.match(result.stdout, /^ok \d+ - scenario-suite\/scenarios\/example\/alpha$/m);
      assert.match(result.stdout, /^not ok \d+ - scenario-suite\/scenarios\/example\/beta$/m);
      assert.doesNotMatch(result.stdout, /\u001b|total:|passing:|failing:/);
      assert.equal(result.stderr, "");
    } else {
      assert.match(result.stdout, /total:\s+6/);
      assert.match(result.stdout, /passing:\s+4/);
      assert.match(result.stdout, /failing:\s+2/);
      assert.match(result.stdout, /\u2713.*scenario-suite\/scenarios\/example\/alpha/);
      assert.match(result.stdout, /\u2717.*scenario-suite\/scenarios\/example\/beta/);
    }
    assert.match(result.stdout, /first-suite\/failure/);
    assert.match(result.stdout, /second-suite\/saves\//);
    const record = JSON.parse(await readFile(log, "utf8"));
    assert.equal(record.pid, result.pid, "Factorio launches must originate in the CLI process");
    assert.equal(record.maximum, expected);
    assert.equal(record.completed, 6);
    assert.deepEqual(record.timeouts, Array(6).fill(option.includes("--timeout") ? 1000 : null));
  }

  const passingName = "second-suite/passing";
  const saveNames = ["a.zip", "b.zip"].map((name) => `second-suite/saves/${name}`);
  for (const flag of ["--test-filter", "--tests-filter"]) {
    for (const [filter, expectedNames] of [
      ["second-suite/passing", [passingName]],
      ["second-suite", [passingName, ...saveNames]],
      ["second*/sav*", saveNames],
    ]) {
      const passing = spawnSync(process.execPath, [
        "--import", pathToFileURL(preload).href, cli, "--factorio-path", binary,
        "--tests-path", testsRoot, flag, filter, "--output", "tap",
      ], {
        encoding: "utf8", timeout: 15000,
        env: { ...process.env, FACTR_MOCK_LOG: log, FACTR_EXPECTED_PEAK: "1" },
      });
      assert.ifError(passing.error);
      assert.equal(passing.status, 0, passing.stdout + passing.stderr);
      assert.match(passing.stdout, /^TAP version 13\n/);
      assert.ok(passing.stdout.endsWith(`\n1..${expectedNames.length}\n`));
      const actualNames = [...passing.stdout.matchAll(/^ok \d+ - (.+)$/gm)].map(([, name]) => name);
      assert.deepEqual(actualNames.sort(), [...expectedNames].sort(), `${flag} ${filter}`);
      assert.equal(JSON.parse(await readFile(log, "utf8")).completed, expectedNames.length);
      assert.doesNotMatch(passing.stdout, /not ok|\u001b|total:/);
      assert.equal(passing.stderr, "");
    }
  }

  const missing = spawnSync(process.execPath, [
    cli, "--factorio-path", binary, "--tests-path", testsRoot,
    "--test-filter", "missing", "--output", "tap",
  ], { encoding: "utf8", timeout: 15000 });
  assert.ifError(missing.error);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /No tests found/);
});

test("reports failures and safely formats names across repeated TAP runs", async () => {
  const tests = new Tests("", [
    { name: "literal # TODO hidden\nBail out! not ok 99 - injected", run: async () =>
      ({ name: "literal # TODO hidden\nBail out! not ok 99 - injected",
        passed: true, ran: true, timedOut: false, outputLimitExceeded: false }) },
    { name: "execution failure", run: async () =>
      ({ name: "execution failure", passed: false, ran: true, timedOut: false, outputLimitExceeded: false,
        error: new Error("mock error\nBail out! injected") }) },
  ], {});
  await tests.add("", "discovery failure", "suite", {});
  for (let i = 0; i < 2; i++) {
    const tap = await text(Readable.from(tests.runAll(2)));
    assert.match(tap, /^TAP version 13\n/);
    assert.match(tap, /\n1\.\.3\n$/);
    assert.equal((tap.match(/^ok /gm) ?? []).length, 1);
    assert.equal((tap.match(/^not ok /gm) ?? []).length, 2);
    assert.match(tap, /literal \\# TODO hidden\\nBail out\\! not ok 99 - injected/);
    assert.match(tap, /mock error/);
    assert.match(tap, /not ok \d+ - suite\/discovery failure/);
    assert.match(tap, /Specify exactly one of scenario or save/);
  }
});

test("formats failure diagnostics as a TAP fail body", async () => {
  const tests = new Tests("", [
    { name: "original", run: async () =>
      ({ name: "failed", passed: false, ran: true, timedOut: false, outputLimitExceeded: false, error: { code: 7 } }) },
  ], {});
  const tap = await text(Readable.from(tests.runAll()));
  assert.equal(tap, 'TAP version 13\nnot ok 1 - failed\n  ---\n  operator: fail\n  stack: "{ code: 7 }"\n  ...\n# tests completed\n1..1\n');
});

test("replaces a test result with numbered nested TAP results", async () => {
  const pass = (name) => ({ name, passed: true, ran: true, timedOut: false, outputLimitExceeded: false });
  const failure = { ...pass("child/fail # detail"), passed: false, error: new Error("child failed") };
  const shared = pass("child/pass");
  const result = {
    ...pass("parent"),
    passed: false,
    error: new Error("parent failure hidden"),
    replaceWith: [shared, { ...pass("nested"), replaceWith: [failure, shared] }],
  };
  const tests = new Tests("", [
    { name: "parent", run: async () => result },
    { name: "other", run: async () => pass("other") },
  ], {});
  const tap = await text(Readable.from(tests.runAll(1)));
  assert.match(tap, /^ok 1 - child\/pass$/m);
  assert.match(tap, /^not ok 2 - child\/fail \\# detail$/m);
  assert.match(tap, /^ok 3 - child\/pass$/m);
  assert.match(tap, /^ok 4 - other$/m);
  assert.match(tap, /child failed/);
  assert.doesNotMatch(tap, /parent failure hidden| - parent| - nested/);
  assert.match(tap, /\n1\.\.4\n$/);

  const output = new PassThrough();
  output.resume();
  const reader = tapArc(Readable.from([tap]), output);
  const [{ summary, plan, ok }] = await once(reader, "done");
  assert.equal(summary.total, 4);
  assert.equal(summary.fail, 1);
  assert.equal(plan.end, 4);
  assert.equal(ok, false);
});

test("a passing replacement overrides a failed parent", async () => {
  const parent = {
    name: "parent", passed: false, ran: true, timedOut: false, outputLimitExceeded: false,
    error: new Error("parent failed"),
    replaceWith: [{ name: "replacement", passed: true, ran: true, timedOut: false, outputLimitExceeded: false }],
  };
  const tests = new Tests("", [{ name: "parent", run: async () => parent }], {});
  const tap = await text(Readable.from(tests.runAll()));
  assert.match(tap, /^ok 1 - replacement$/m);
  assert.doesNotMatch(tap, /parent failed|not ok/);
  assert.match(tap, /\n1\.\.1\n$/);
  const output = new PassThrough();
  output.resume();
  const [{ ok }] = await once(tapArc(Readable.from([tap]), output), "done");
  assert.equal(ok, true);
});

test("rejects empty and circular test result replacements", async () => {
  const empty = { name: "empty", passed: true, ran: true, timedOut: false, outputLimitExceeded: false, replaceWith: [] };
  const circular = { name: "circular", passed: true, ran: true, timedOut: false, outputLimitExceeded: false };
  circular.replaceWith = [circular];
  for (const [result, message] of [
    [empty, /replacement must be a non-empty array: empty/],
    [circular, /Circular test result replacement: circular/],
  ]) {
    const tests = new Tests("", [{ name: result.name, run: async () => result }], {});
    await assert.rejects(text(Readable.from(tests.runAll())), message);
  }
});

test("invalid replacements cancel and await other running tests", async () => {
  let stopped = false;
  const slow = {
    name: "slow",
    run: async (timeout, signal) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      stopped = true;
      return { name: "slow", passed: true, ran: true, timedOut: false, outputLimitExceeded: false };
    },
  };
  const invalid = {
    name: "invalid",
    run: async () => ({
      name: "invalid", passed: true, ran: true, timedOut: false,
      outputLimitExceeded: false, replaceWith: [],
    }),
  };
  const tests = new Tests("", [slow, invalid], {});
  await assert.rejects(text(Readable.from(tests.runAll(2))), /replacement must be a non-empty array/);
  assert.equal(stopped, true);
});

test("names results for unexpected test runner errors", async () => {
  const tests = new Tests("", [
    { name: "unexpected", run: async () => { throw new Error("runner failed"); } },
  ], {});
  const tap = await text(Readable.from(tests.runAll()));
  assert.match(tap, /^not ok 1 - unexpected$/m);
  assert.match(tap, /runner failed/);
});

test("tap-arc reports a passing test while another test is still running", { timeout: 5000 }, async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  let slowFinished = false;
  const pass = { passed: true, ran: true, timedOut: false, outputLimitExceeded: false };
  const tests = new Tests("", [
    { name: "fast", run: async () => ({ ...pass, name: "fast" }) },
    { name: "slow", run: async () => { await gate; slowFinished = true; return { ...pass, name: "slow" }; } },
  ], {});
  const output = new PassThrough();
  output.resume();
  const reader = tapArc(Readable.from(tests.runAll(2)), output);
  const done = once(reader, "end");
  const [result] = await once(reader, "pass");
  assert.equal(result.desc, "fast");
  assert.equal(slowFinished, false);
  release();
  await done;
});

test("API streams results before the remaining Factorio runs complete", { timeout: 5000 }, async (t) => {
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "smoke", "fast", { arg: "fast" }, "");
  await testFolder(testsRoot, "smoke", "slow", { arg: "slow" }, "");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  let slowFinished = false;
  t.mock.method(FactorioInstance.prototype, "run", async (args) => {
    if (args[args.indexOf("--test-arg") + 1] === "slow") {
      await gate;
      slowFinished = true;
    }
  });
  const { tap: stream } = factr({ testsPath: testsRoot, factorioPath: binary, testsFilter: "sm*/?*", jobs: 2 });
  assert.ok(stream instanceof Readable);
  assert.equal(stream.readableObjectMode, false);
  let tap = "";
  try {
    for await (const chunk of stream) {
      tap += chunk.toString();
      if (tap.includes("smoke/fast")) {
        assert.equal(slowFinished, false);
        release();
        break;
      }
    }
  } finally {
    release();
  }
  assert.match(tap, /^TAP version 13\n/);
  assert.match(tap, /ok 1 - smoke\/fast/);
});

test("API runs are independent and do not write to the terminal or set exit status", async (t) => {
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "smoke", "pass", {}, "");
  await testFolder(testsRoot, "smoke", "fail", { arg: "fail" }, "");
  await testFolder(testsRoot, "other", "ignored", {}, "");
  let launches = 0;
  t.mock.method(FactorioInstance.prototype, "run", async (args) => {
    launches++;
    if (args[args.indexOf("--test-arg") + 1] === "fail") throw new Error("Factorio failed");
  });
  const exitCode = process.exitCode;
  const stdout = t.mock.method(process.stdout, "write", () => true);
  const stderr = t.mock.method(process.stderr, "write", () => true);
  let outputs;
  try {
    outputs = await Promise.all([1, 2].map(() => text(factr({
      testsPath: testsRoot, factorioPath: binary, testsFilter: "smoke", jobs: 1,
    }).tap)));
  } finally {
    stdout.mock.restore();
    stderr.mock.restore();
  }
  assert.equal(stdout.mock.calls.length, 0);
  assert.equal(stderr.mock.calls.length, 0);
  assert.equal(process.exitCode, exitCode);
  assert.equal(launches, 4);
  for (const tap of outputs) {
    assert.match(tap, /^TAP version 13\n/);
    assert.match(tap, /^not ok 1 - smoke\/fail$/m);
    assert.match(tap, /^ok 2 - smoke\/pass$/m);
    assert.match(tap, /Factorio failed/);
    assert.match(tap, /\n1\.\.2\n$/);
    assert.doesNotMatch(tap, /ignored|\u001b|total:/);
  }
});

test("API rejects invalid options and exposes runner failures as stream errors", async (t) => {
  assert.throws(() => factr({}), /--tests-path is required/);
  assert.throws(() => factr({ testsPath: "tests", testsFilter: "suite/" }), /--tests-filter must be/);
  for (const jobs of [0, -1, 1.5, NaN, Infinity, "2", "many"]) {
    assert.throws(() => factr({ testsPath: "tests", jobs }), /--jobs must be/);
  }
  for (const timeout of [0, -1, 1.5, NaN, Infinity, 2147483648, "500", null]) {
    assert.throws(() => factr({ testsPath: "tests", timeout }), /--timeout must be/);
  }
  const { root } = await fixture(t);
  const binary = await factorioInstall(root);
  await assert.rejects(text(factr({
    testsPath: join(root, "missing"), factorioPath: binary,
  }).tap), { code: "ENOENT" });
  const testsRoot = join(root, "tests");
  await mkdir(testsRoot);
  await assert.rejects(text(factr({
    testsPath: testsRoot, factorioPath: binary,
  }).tap), /No tests found/);
  await testFolder(testsRoot, "suite", "invalid", { ticks: "many" });
  await assert.rejects(text(factr({
    testsPath: testsRoot, factorioPath: binary,
  }).tap), /Invalid test specification/);
});

test("wall-clock timeout terminates real Factorio and runs after before cleanup", {
  skip: !process.env.FACTR_INTEGRATION_FACTORIO,
  timeout: 20000,
}, async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  const writePaths = trackCleanrooms(t);
  const folder = await testFolder(testsRoot, "suite", "timeout", { ticks: 2147483647 },
    `local logged = false
    script.on_event(defines.events.on_tick, function()
      if not logged then
        log("factr-real-timeout")
        logged = true
      end
    end)`);
  await writeHooks(folder, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
export async function after(context) {
  assert.equal(context.result.ran, true);
  assert.equal(context.result.passed, false);
  assert.equal(context.result.timedOut, true);
  assert.ok((await context.readLog()).includes('factr-real-timeout'));
  await writeFile(${JSON.stringify(join(folder, "after.txt"))}, 'checked');
}
`);
  const tap = await text(factr({
    testsPath: testsRoot, factorioPath: process.env.FACTR_INTEGRATION_FACTORIO,
    timeout: 5000,
  }).tap);
  assert.match(tap, /^not ok 1 /m);
  assert.match(tap, /timed out after 5000 milliseconds/);
  assert.equal(await readFile(join(folder, "after.txt"), "utf8"), "checked");
  await assertCleanroomsRemoved(writePaths);
});

test("CLI runs real Factorio and reports pass, failure and filters", {
  skip: !process.env.FACTR_INTEGRATION_FACTORIO,
  timeout: 120000,
}, async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  await testFolder(testsRoot, "smoke", "pass", { ticks: 120, arg: "expected" },
    "script.on_event(defines.events.on_tick, function() script.finish_test(script.test_arg == 'expected') end)");
  await testFolder(testsRoot, "smoke", "fail", { ticks: 120 },
    "script.on_event(defines.events.on_tick, function() script.finish_test(false) end)");
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (filter, detect = false) => spawnSync(process.execPath, [
    cli, ...(detect ? [] : ["--factorio-path", process.env.FACTR_INTEGRATION_FACTORIO]),
    "--tests-path", testsRoot, "--tests-filter", filter,
  ], { encoding: "utf8", timeout: 55000 });

  const passing = run("sm*/p*");
  assert.ifError(passing.error);
  assert.equal(passing.status, 0, passing.stdout + passing.stderr);
  assert.match(passing.stdout, /pass/);
  assert.match(passing.stdout, /total:\s+1/);

  const both = run("smoke");
  assert.ifError(both.error);
  assert.equal(both.status, 1, both.stdout + both.stderr);
  assert.match(both.stdout, /pass/);
  assert.match(both.stdout, /fail/);

  const detected = run("smoke/pass", true);
  assert.ifError(detected.error);
  assert.equal(detected.status, 0, detected.stdout + detected.stderr);
  assert.match(detected.stdout, /total:\s+1/);

  const missing = run("smoke/missing");
  assert.ifError(missing.error);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout + missing.stderr, /No tests found/);

  const tap = await text(factr({
    testsPath: testsRoot, factorioPath: process.env.FACTR_INTEGRATION_FACTORIO,
  }).tap);
  assert.match(tap, /^ok \d+ - smoke\/pass$/m);
  assert.match(tap, /^not ok \d+ - smoke\/fail$/m);
  assert.match(tap, /\n1\.\.2\n$/);

  const dev = spawnSync(process.execPath, [
    fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
    "--factorio-path", process.env.FACTR_INTEGRATION_FACTORIO,
    "--tests-path", testsRoot, "--tests-filter", "smoke/pass",
  ], { encoding: "utf8", timeout: 55000 });
  assert.ifError(dev.error);
  assert.equal(dev.status, 0, dev.stdout + dev.stderr);
  assert.match(dev.stdout, /total:\s+1/);
});

test("real Factorio exposes log, stdout, and script-output to after hooks", {
  skip: !process.env.FACTR_INTEGRATION_FACTORIO,
  timeout: 120000,
}, async (t) => {
  const { root } = await fixture(t);
  const testsRoot = join(root, "tests");
  const writePaths = trackCleanrooms(t);
  for (const name of ["pass", "fail"]) {
    const folder = await testFolder(testsRoot, "hooks", name, { ticks: 120, arg: name },
      `script.on_event(defines.events.on_tick, function()
        log("factr-hook-log-" .. script.test_arg)
        print("factr-hook-print-" .. script.test_arg)
        helpers.write_file("lua-test-output.txt", "result-" .. script.test_arg, false)
        script.finish_test(script.test_arg == "pass")
      end)`);
    await writeHooks(folder, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
export async function after(context) {
  const { result } = context;
  const log = await context.readLog();
  const stdout = context.readStdout();
  const scriptOutput = await context.readScriptOutput('lua-test-output.txt');
  const logMarker = ${JSON.stringify("factr-hook-log-" + name)};
  const printMarker = ${JSON.stringify("factr-hook-print-" + name)};
  assert.equal(result.ran, true);
  assert.equal(typeof stdout, 'string');
  assert.ok(stdout.includes(logMarker), stdout);
  assert.ok(stdout.includes(printMarker), stdout);
  assert.ok(log.includes(logMarker), log);
  assert.equal(log.includes(printMarker), false, log);
  assert.equal(scriptOutput, ${JSON.stringify("result-" + name)});
  await writeFile(${JSON.stringify(join(folder, "hook-result.json"))}, JSON.stringify({
    passed: result.passed,
    ran: result.ran,
    stdout,
    log,
    scriptOutput,
  }));
}
`);
  }
  const tap = await text(factr({
    testsPath: testsRoot, factorioPath: process.env.FACTR_INTEGRATION_FACTORIO, jobs: 2,
  }).tap);
  assert.match(tap, /^ok \d+ - hooks\/pass$/m);
  assert.match(tap, /^not ok \d+ - hooks\/fail$/m);
  assert.match(tap, /\n1\.\.2\n$/);
  await Promise.all(["pass", "fail"].map(async (name) => {
    const report = JSON.parse(await readFile(join(testsRoot, "hooks", name, "hook-result.json"), "utf8"));
    assert.equal(report.passed, name === "pass");
    assert.equal(report.ran, true);
    assert.equal(report.scriptOutput, "result-" + name);
    assert.ok(report.stdout.includes(`factr-hook-log-${name}`));
    assert.ok(report.stdout.includes(`factr-hook-print-${name}`));
    assert.ok(report.log.includes(`factr-hook-log-${name}`));
    assert.equal(report.log.includes(`factr-hook-print-${name}`), false);
    const other = name === "pass" ? "fail" : "pass";
    for (const output of [report.stdout, report.log]) {
      assert.equal(output.includes(`factr-hook-log-${other}`), false);
      assert.equal(output.includes(`factr-hook-print-${other}`), false);
    }
  }));
  assert.equal(new Set(writePaths).size, 2);
  await assertCleanroomsRemoved(writePaths);
});

test("real Factorio runs a mod scenario and a generated save", {
  skip: !process.env.FACTR_INTEGRATION_FACTORIO,
  timeout: 120000,
}, async (t) => {
  const { root, base } = await fixture(t);
  const factorio = await createFactorioInstance(process.env.FACTR_INTEGRATION_FACTORIO, true);
  base.binary_path = factorio.binary_path;
  base.read_data_path = factorio.read_data_path;
  const source = join(base.mods_dir.path, "example");
  await mkdir(join(source, "scenarios", "sample"), { recursive: true });
  await writeFile(join(source, "info.json"), JSON.stringify({
    name: "example", version: "1.0.0", factorio_version: "2.1", title: "example", author: "test",
  }));
  await writeFile(join(source, "scenarios", "sample", "control.lua"),
    "script.on_event(defines.events.on_tick, function() script.finish_test(true) end)");
  const collection = new Tests(root, [], base);
  const [scenario] = await collection.expand(root, "scenario", "suite", { scenario: "example/s*", ticks: 120 });
  assert.equal((await scenario.run()).passed, true);
  const cleanroom = new Cleanroom(base);
  try {
    await cleanroom.setup();
    await cleanroom.factorio.mod_list.save();
    await cleanroom.factorio.run(["--create", join(root, "sample.zip")]);
  } finally {
    await cleanroom.teardown();
  }
  const [save] = await collection.expand(root, "save", "suite", { save: "*.zip", ticks: 2 });
  assert.equal((await save.run()).passed, true);
});
