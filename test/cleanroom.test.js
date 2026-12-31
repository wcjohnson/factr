import assert from "node:assert/strict";
import fsp, { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Cleanroom } from "../dist/cleanroom.js";
import { ConfigIni } from "../dist/factorio/config-ini.js";
import { createModdedFactorioInstance } from "../dist/factorio/factorio-instance.js";
import { ModList } from "../dist/factorio/mod-list.js";
import { ModSettings } from "../dist/factorio/mod-settings.js";

async function setupCleanroom(t) {
  const cleanroom = new Cleanroom({ binary_path: process.execPath, read_data_path: tmpdir() });
  let directory;
  const save = ConfigIni.prototype.save;
  t.mock.method(ConfigIni.prototype, "save", async function () {
    directory = dirname(this.path);
    await save.call(this);
  });
  t.after(() => cleanroom.teardown());
  try {
    await cleanroom.setup();
  } finally {
    t.mock.restoreAll();
  }
  return { cleanroom, directory };
}

test("setup leaves built-in mods unspecified until explicitly enabled", async (t) => {
  const { cleanroom } = await setupCleanroom(t);
  assert.deepEqual(cleanroom.factorio.mod_list.mods, []);

  await cleanroom.installMod("base");
  assert.deepEqual(cleanroom.factorio.mod_list.mods, [{ name: "base", enabled: true }]);
});

test("setup overlaps independent writes and drains them before reporting a failure", async (t) => {
  const cleanroom = new Cleanroom({ binary_path: process.execPath, read_data_path: tmpdir() });
  const failure = new Error("config write failed");
  const originalMkdir = fsp.mkdir;
  const writes = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  let directory;
  let configStarted = false;
  let completed = 0;
  t.mock.method(fsp, "mkdir", (...args) => {
    directory = dirname(args[0]);
    signalStarted();
    const write = (async () => {
      await gate;
      await originalMkdir(...args);
      completed++;
    })();
    writes.push(write);
    return write;
  });
  t.mock.method(ConfigIni.prototype, "save", async () => {
    configStarted = true;
    throw failure;
  });
  syncBuiltinESMExports();
  const setup = cleanroom.setup();
  let settled = false;
  const observed = setup.then(() => { settled = true; }, () => { settled = true; });
  try {
    await started;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(configStarted, true);
    assert.equal(writes.length, 2);
    assert.equal(settled, false, "setup must wait for sibling writes after failure");
    release();
    await assert.rejects(setup, (error) => error === failure);
    assert.equal(completed, 2);
  } finally {
    release();
    await observed;
    await Promise.allSettled(writes);
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await cleanroom.teardown();
  }
  await assert.rejects(lstat(directory), { code: "ENOENT" });
});

test("loads mod lists and settings concurrently while preserving missing-file errors", async (t) => {
  const { cleanroom } = await setupCleanroom(t);
  const started = [];
  for (const [type, name] of [[ModList, "list"], [ModSettings, "settings"]]) {
    const load = type.prototype.load;
    t.mock.method(type.prototype, "load", async function () {
      started.push(name);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(started.length, 2, "both loads must start before either completes");
      return load.call(this);
    });
  }
  const factorio = await createModdedFactorioInstance(cleanroom.factorio, false);
  assert.deepEqual(factorio.mod_list.mods, []);
  started.length = 0;
  await assert.rejects(
    createModdedFactorioInstance(cleanroom.factorio, true),
    /Mod list not found/,
  );
  await cleanroom.factorio.mod_list.save();
  started.length = 0;
  await assert.rejects(
    createModdedFactorioInstance(cleanroom.factorio, true),
    /Mod settings not found/,
  );
});

test("teardown removes the cleanroom without following directory links", async (t) => {
  const external = await mkdtemp(join(tmpdir(), "factr-external-"));
  t.after(() => rm(external, { recursive: true, force: true }));
  const source = join(external, "source");
  await mkdir(join(source, "nested"), { recursive: true });
  await writeFile(join(source, "nested", "keep.txt"), "keep");

  const { cleanroom, directory } = await setupCleanroom(t);
  await writeFile(join(directory, "out", "result.txt"), "remove");
  await symlink(source, join(directory, "mods", "linked-mod"), "junction");
  await symlink(source, join(directory, "out", "linked-dir"), "junction");
  await symlink(join(external, "missing"), join(directory, "mods", "broken-link"), "junction");

  await cleanroom.teardown();

  await assert.rejects(lstat(directory), { code: "ENOENT" });
  assert.equal(await readFile(join(source, "nested", "keep.txt"), "utf8"), "keep");
  await cleanroom.teardown();
});

test("teardown removes file links without removing their targets", {
  skip: process.platform === "win32",
}, async (t) => {
  const external = await mkdtemp(join(tmpdir(), "factr-external-"));
  t.after(() => rm(external, { recursive: true, force: true }));
  const source = join(external, "mod.zip");
  await writeFile(source, "keep");
  const { cleanroom, directory } = await setupCleanroom(t);
  await symlink(source, join(directory, "mods", "mod_1.0.0.zip"), "file");

  await cleanroom.teardown();

  await assert.rejects(lstat(directory), { code: "ENOENT" });
  assert.equal(await readFile(source, "utf8"), "keep");
});

test("teardown tolerates a missing or never-created cleanroom", async (t) => {
  await new Cleanroom(undefined).teardown();
  const { cleanroom, directory } = await setupCleanroom(t);
  await rm(directory, { recursive: true });

  await cleanroom.teardown();
});
