import assert from "node:assert/strict";
import fsp, { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModsDir } from "../dist/factorio/mods-dir.js";
import { checkIsValidModDir } from "../dist/factorio/mod-info.js";

async function tempDir(t) {
  const directory = await mkdtemp(join(tmpdir(), "factr-mods-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function modFolder(path, version) {
  await mkdir(path);
  await writeFile(join(path, "info.json"), JSON.stringify({ name: "foo", version }));
}

test("has returns the highest version among folders and zips", async (t) => {
  const mods = await tempDir(t);
  await modFolder(join(mods, "foo_1.0.9"), "1.0.9");
  await writeFile(join(mods, "foo_1.0.10.zip"), "");

  assert.deepEqual(await new ModsDir(mods).has("foo"), {
    version: "1.0.10",
    name: "foo",
    from: "zip",
    path: join(mods, "foo_1.0.10.zip"),
  });
});

test("has finds a linked versioned folder and prefers it to the same zip", async (t) => {
  const mods = await tempDir(t);
  const source = join(await tempDir(t), "source");
  await modFolder(source, "2.0.0");
  await symlink(source, join(mods, "foo_2.0.0"), "junction");
  await writeFile(join(mods, "foo_2.0.0.zip"), "");

  assert.deepEqual(await new ModsDir(mods).has("foo"), {
    version: "2.0.0",
    name: "foo",
    from: "folder",
    path: join(mods, "foo_2.0.0"),
  });
});

test("has ignores entries that are not a version of the mod", async (t) => {
  const mods = await tempDir(t);
  await writeFile(join(mods, "foo_bar_1.0.0.zip"), "");
  await writeFile(join(mods, "foobar_1.0.0.zip"), "");
  await writeFile(join(mods, "foo_1.0.0"), "");

  assert.equal(await new ModsDir(mods).has("foo"), undefined);
});

test("has trusts folder names without reading info.json", async (t) => {
  const mods = await tempDir(t);
  await modFolder(join(mods, "foo_3.0.0"), "1.0.0");
  await mkdir(join(mods, "bar_2"));

  assert.equal((await new ModsDir(mods).has("foo")).version, "3.0.0");
  assert.equal((await new ModsDir(mods).has("bar_2")).version, undefined);
});

test("list reports mods from directory entries alone", async (t) => {
  const mods = await tempDir(t);
  await mkdir(join(mods, "dev-mod"));
  await mkdir(join(mods, "under_score_2_1.0.0"));
  await mkdir(join(mods, ".git"));
  await symlink(await tempDir(t), join(mods, "linked"), "junction");
  for (const file of ["foo_1.0.0.zip", "foo_1.1.0.zip", "bare.zip",
    "mod-list.json", "mod-settings.dat"]) {
    await writeFile(join(mods, file), "");
  }

  const listed = (await new ModsDir(mods).list())
    .map(({ name, version, from }) => `${name} ${version} ${from}`)
    .sort();
  assert.deepEqual(listed, [
    "bare undefined zip",
    "dev-mod undefined folder",
    "foo 1.0.0 zip",
    "foo 1.1.0 zip",
    "linked undefined folder",
    "under_score_2 1.0.0 folder",
  ]);
});

test("link follows a chain of links, and relinking is a no-op", async (t) => {
  const root = await tempDir(t);
  const source = join(root, "checkout");
  await modFolder(source, "1.0.0");
  const alias = join(root, "alias");
  await symlink(source, alias, "junction");
  await mkdir(join(root, "mods"));
  const mods = new ModsDir(join(root, "mods"));
  const entry = { name: "foo", version: "1.0.0", from: "folder", path: alias };
  const linked = await mods.link(entry);

  assert.equal(linked.path, join(root, "mods", "foo_1.0.0"));
  assert.ok((await lstat(linked.path)).isSymbolicLink());
  assert.equal(await realpath(linked.path), await realpath(source));
  assert.deepEqual(await mods.link(entry), linked);
});

test("link overlaps independent source and real-path checks", async (t) => {
  const root = await tempDir(t);
  const source = join(root, "source");
  await modFolder(source, "1.0.0");
  const mods = new ModsDir(join(root, "mods"));
  await mkdir(mods.path);
  const started = [];
  for (const method of ["stat", "realpath"]) {
    const original = fsp[method];
    t.mock.method(fsp, method, async (...args) => {
      if (args[0] === source || (method === "realpath" && args[0] === mods.path)) {
        started.push(`${method}:${args[0]}`);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(started.length, 3, "all independent checks must start together");
      }
      return original(...args);
    });
  }
  syncBuiltinESMExports();
  try {
    const linked = await mods.link({ name: "foo", version: "1.0.0", from: "folder", path: source });
    assert.ok((await lstat(linked.path)).isSymbolicLink());
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("link leaves an existing different mod alone", async (t) => {
  const root = await tempDir(t);
  await writeFile(join(root, "foo.zip"), "new");
  await mkdir(join(root, "mods"));
  await writeFile(join(root, "mods", "foo_1.0.0.zip"), "old");

  await assert.rejects(
    new ModsDir(join(root, "mods")).link(
      { name: "foo", version: "1.0.0", from: "zip", path: join(root, "foo.zip") },
    ),
    { code: /^(EEXIST|EPERM)$/ },
  );
  assert.equal(await readFile(join(root, "mods", "foo_1.0.0.zip"), "utf8"), "old");
});

test("link rejects a missing source without creating anything", async (t) => {
  const root = await tempDir(t);

  await assert.rejects(
    new ModsDir(root).link(
      { name: "foo", version: undefined, from: "folder", path: join(root, "gone") },
    ),
    { code: "ENOENT" },
  );
  assert.deepEqual(await readdir(root), []);
});

test("link requires an existing mods directory", async (t) => {
  const root = await tempDir(t);
  const source = join(root, "foo");
  await modFolder(source, "1.0.0");
  const entry = { name: "foo", version: "1.0.0", from: "folder", path: source };

  await assert.rejects(new ModsDir(join(root, "mods")).link(entry), { code: "ENOENT" });
  await writeFile(join(root, "file"), "");
  await assert.rejects(new ModsDir(join(root, "file")).link(entry), /not a directory/);
  assert.deepEqual((await readdir(root)).sort(), ["file", "foo"]);
});

test("link rejects UNC paths", { skip: process.platform !== "win32" }, async (t) => {
  const root = await tempDir(t);
  const unc = "\\\\server\\share\\foo";
  const entry = { name: "foo", version: undefined, from: "folder", path: root };

  await assert.rejects(new ModsDir(root).link({ ...entry, path: unc }), /UNC/);
  await assert.rejects(new ModsDir(unc).link(entry), /UNC/);
  await assert.rejects(new ModsDir("\\\\?\\UNC\\server\\share").link(entry), /UNC/);
});

// Simulates Windows without the privilege to create file symlinks
for (const [method, denied] of [
  ["a hard link", ["symlink"]],
  ["a copy", ["symlink", "link"]],
]) {
  test(`link makes a zip available through ${method} when denied`, async (t) => {
    const root = await tempDir(t);
    const source = join(root, "source.zip");
    await writeFile(source, "zip data");
    for (const name of denied) {
      t.mock.method(fsp, name, async () => {
        throw Object.assign(new Error("denied"), { code: "EPERM" });
      });
    }
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    const mods = new ModsDir(join(root, "mods"));
    await mkdir(mods.path);
    const entry = { name: "foo", version: "1.0.0", from: "zip", path: source };
    const linked = await mods.link(entry);

    assert.equal(await readFile(linked.path, "utf8"), "zip data");
    const originalReadFile = fsp.readFile;
    t.mock.method(fsp, "readFile", async () => {
      assert.fail("Linking must not read ZIP contents");
    });
    syncBuiltinESMExports();
    if (method === "a copy") {
      await assert.rejects(mods.link(entry), { code: /^(EEXIST|EPERM)$/ });
    } else {
      assert.deepEqual(await mods.link(entry), linked);
    }
    assert.equal(await originalReadFile(linked.path, "utf8"), "zip data");
  });
}

test("has returns undefined when the mods directory is missing", async (t) => {
  const mods = join(await tempDir(t), "missing");

  assert.equal(await new ModsDir(mods).has("foo"), undefined);
});

test("createMod creates a valid unversioned mod directory", async (t) => {
  const root = await tempDir(t);
  const mods = new ModsDir(root);

  await mods.createMod("foo", "1.2.3");

  const modPath = join(root, "foo");
  assert.deepEqual(await readdir(root), ["foo"]);
  assert.deepEqual(JSON.parse(await readFile(join(modPath, "info.json"), "utf8")), {
    name: "foo",
    version: "1.2.3",
    factorio_version: "2.1",
    title: "foo",
    author: "anonymous",
  });
  assert.equal(await checkIsValidModDir(modPath, "foo", "1.2.3"), true);
  assert.equal((await mods.hasVersion("foo", "1.2.3")).path, modPath);
});

test("createMod rejects existing mods without modifying them", async (t) => {
  for (const existing of ["foo", "foo_2.0.0", "foo_2.0.0.zip"]) {
    const root = await tempDir(t);
    if (existing.endsWith(".zip")) {
      await writeFile(join(root, existing), "original");
    } else {
      await modFolder(join(root, existing), "2.0.0");
    }

    await assert.rejects(new ModsDir(root).createMod("foo", "1.0.0"), /already exists/);
    assert.deepEqual(await readdir(root), [existing]);
    const contents = existing.endsWith(".zip")
      ? await readFile(join(root, existing), "utf8")
      : await readFile(join(root, existing, "info.json"), "utf8");
    assert.equal(contents, existing.endsWith(".zip") ? "original" : '{"name":"foo","version":"2.0.0"}');
  }
});

test("createMod requires an existing mods directory", async (t) => {
  const root = await tempDir(t);
  await assert.rejects(new ModsDir(join(root, "missing")).createMod("foo", "1.0.0"),
    { code: "ENOENT" });
  assert.deepEqual(await readdir(root), []);
});

test("createMod rejects invalid names and versions without creating files", async (t) => {
  const root = await tempDir(t);
  const mods = new ModsDir(root);
  for (const name of ["", "../foo", "foo\\bar", ".hidden", "node_modules", "a".repeat(101)]) {
    await assert.rejects(mods.createMod(name, "1.0.0"), /Invalid mod name/);
  }
  for (const version of ["", "1.0", "1.0.0-beta", "1.0.65536"]) {
    await assert.rejects(mods.createMod("foo", version), /Invalid mod version/);
  }
  assert.deepEqual(await readdir(root), []);
});
