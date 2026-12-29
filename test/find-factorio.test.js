import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findFactorioBinaryPath } from "../dist/factorio/find-factorio.js";

// Redirect every location the search derives from the environment into a temp dir.
// Linux is simulated because it depends only on the platform and home directory.
async function fakeLinuxHome(t) {
  const home = await mkdtemp(join(os.tmpdir(), "factr-find-"));
  t.mock.method(os, "platform", () => "linux");
  t.mock.method(os, "homedir", () => home);
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await rm(home, { recursive: true, force: true });
  });
  return home;
}

async function createFile(path, contents = "") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

test("finds Factorio in a secondary Steam library", async (t) => {
  const home = await fakeLinuxHome(t);
  const library = join(home, "games\\library");
  const binary = join(library, "steamapps/common/Factorio/bin/x64/factorio");
  await createFile(binary);
  await createFile(
    join(home, ".steam/steam/steamapps/libraryfolders.vdf"),
    `"libraryfolders" { "0" { "path"\t\t${JSON.stringify(library)} } }`,
  );

  assert.equal(await findFactorioBinaryPath(), binary);
});

test("finds a standalone install without Steam", async (t) => {
  const home = await fakeLinuxHome(t);
  const binary = join(home, "factorio/bin/x64/factorio");
  await createFile(binary);

  assert.equal(await findFactorioBinaryPath(), binary);
});

test("returns undefined on an unsupported platform", async (t) => {
  t.mock.method(os, "platform", () => "freebsd");
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.equal(await findFactorioBinaryPath(), undefined);
});
