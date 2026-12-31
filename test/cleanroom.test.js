import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Cleanroom } from "../dist/cleanroom.js";
import { ConfigIni } from "../dist/factorio/config-ini.js";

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
