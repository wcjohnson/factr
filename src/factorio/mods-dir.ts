import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { createMinimalModInfo, type ModInfo } from './mod-info.ts';

export interface ModDirEntry {
  version: string | undefined;
  name: string;
  from: 'folder' | 'zip';
  path: string;
}

async function probeModDir(mod_path: string) {
  const resolved_path = path.resolve(mod_path, 'info.json');
  try {
    const jsonstr = await fsp.readFile(resolved_path, 'utf8');
    if (jsonstr) {
      const info: ModInfo = JSON.parse(jsonstr);
      return { mod_path, info };
    }
  } catch (error) {}
  return undefined;
}

/** Read the entries of a mods directory; a missing directory has none. */
async function readModEntries(mods_path: string) {
  try {
    return await fsp.readdir(mods_path, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Reject Windows network paths, but not local `\\?\C:\` style paths. */
function assertNotUnc(file_path: string) {
  if (/^\\\\(?![?.]\\(?!UNC\\))/i.test(file_path)) {
    throw new Error(`UNC paths are not supported: ${file_path}`);
  }
}

export class ModsDir {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** Determine if the given mod exists in the vfs, insisting on a specific version. */
  public async hasVersion(
    mod_name: string,
    version: string,
  ): Promise<ModDirEntry | undefined> {
    let test_path = path.resolve(this.path, mod_name);
    let result = await probeModDir(test_path);
    if (result && result.info.version === version) {
      return {
        version: result.info.version,
        name: mod_name,
        from: 'folder',
        path: test_path,
      };
    }

    test_path = path.resolve(this.path, `${mod_name}_${version}`);
    result = await probeModDir(test_path);
    if (result && result.info.version === version) {
      return {
        version: result.info.version,
        name: mod_name,
        from: 'folder',
        path: test_path,
      };
    }

    test_path = path.resolve(this.path, `${mod_name}_${version}.zip`);
    try {
      await fsp.access(test_path);
      return {
        version: version!,
        name: mod_name,
        from: 'zip',
        path: test_path,
      };
    } catch (error) {}

    return undefined;
  }

  /**
   * Determine if a mod exists in the vfs, regardless of version, trusting
   * filenames. An unversioned folder wins (its version is unknown); otherwise the
   * highest version is returned.
   */
  public async hasAny(mod_name: string): Promise<ModDirEntry | undefined> {
    const mods = await this.list();

    // Compare filenames, so a mod whose name ends like a version still matches
    const unversioned = mods.find(
      (mod) => mod.from === 'folder' && path.basename(mod.path) === mod_name,
    );
    if (unversioned) {
      return { ...unversioned, name: mod_name, version: undefined };
    }

    return mods
      .filter((mod) => mod.name === mod_name && mod.version !== undefined)
      .sort(
        (a, b) =>
          b.version!.localeCompare(a.version!, undefined, { numeric: true }) ||
          // A folder beats a zip of the same version, as in hasVersion
          Number(a.from === 'zip') - Number(b.from === 'zip'),
      )[0];
  }

  /** Determine if a mod exists in the vfs, optionally insisting on a specific version. */
  public async has(
    mod_name: string,
    version?: string,
  ): Promise<ModDirEntry | undefined> {
    if (version === undefined) {
      return this.hasAny(mod_name);
    } else {
      return this.hasVersion(mod_name, version);
    }
  }

  /**
   * List every mod in the directory, including multiple versions of the same
   * mod, judging by directory entries alone.
   */
  public async list(): Promise<ModDirEntry[]> {
    const mods: ModDirEntry[] = [];
    for (const entry of await readModEntries(this.path)) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const isZip = entry.name.endsWith('.zip') && !entry.isDirectory();
      // Symlinks are assumed to be linked mod folders, as readdir can't say
      if (!isZip && !entry.isDirectory() && !entry.isSymbolicLink()) continue;

      const stem = isZip ? entry.name.slice(0, -4) : entry.name;
      const match = /^(.+)_([\d.]+)$/.exec(stem);
      mods.push({
        name: match?.[1] ?? stem,
        version: match?.[2],
        from: isZip ? 'zip' : 'folder',
        path: path.resolve(this.path, entry.name),
      });
    }
    return mods;
  }

  /**
   * Link `from` (assumed to be either a zip or folder mod in another directory)
   * into this mods directory, which must already exist, named as Factorio
   * expects. Linking what is already there is a no-op; anything else in the way
   * is left alone and throws. UNC paths are not supported.
   *
   * If `from.path` is itself a link, the new link points at it rather than at its
   * target, and the OS follows the chain. Where zips can't be symlinked (Windows
   * without Developer Mode), they are hard linked, or copied across volumes.
   */
  public async link(from: ModDirEntry): Promise<ModDirEntry> {
    const source = path.resolve(from.path);
    const mods_path = path.resolve(this.path);
    assertNotUnc(source);
    assertNotUnc(mods_path);

    if (!(await fsp.stat(mods_path)).isDirectory()) {
      throw new Error(`Mods path is not a directory: ${mods_path}`);
    }
    // Follows links, so a missing source or a link cycle fails here
    const sourceStats = await fsp.stat(source, { bigint: true });
    // Either path may itself be a link leading to a UNC path
    assertNotUnc(await fsp.realpath(source));
    assertNotUnc(await fsp.realpath(mods_path));

    const stem = from.version ? `${from.name}_${from.version}` : from.name;
    const target = path.resolve(
      mods_path,
      from.from === 'zip' ? `${stem}.zip` : stem,
    );
    const linked: ModDirEntry = { ...from, path: target };

    try {
      const targetStats = await fsp.stat(target, { bigint: true });
      if (
        (targetStats.dev === sourceStats.dev &&
          targetStats.ino === sourceStats.ino) ||
        // An earlier copy is a different file with the same contents
        (from.from === 'zip' &&
          targetStats.size === sourceStats.size &&
          (await fsp.readFile(target)).equals(await fsp.readFile(source)))
      ) {
        return linked;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (from.from === 'folder') {
      // The type only matters on Windows, where junctions need no privileges
      await fsp.symlink(source, target, 'junction');
      return linked;
    }

    try {
      await fsp.symlink(source, target, 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      try {
        await fsp.link(await fsp.realpath(source), target);
      } catch {
        await fsp.copyFile(source, target, fsp.constants.COPYFILE_EXCL);
      }
    }
    return linked;
  }

  /** Ensure that the mods directory exists, creating it if necessary. */
  public async ensureExists(): Promise<void> {
    try {
      const stats = await fsp.stat(this.path);
      if (!stats.isDirectory()) {
        throw new Error(`Mods path is not a directory: ${this.path}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await fsp.mkdir(this.path, { recursive: true });
      } else {
        throw error;
      }
    }
  }

  /** Create an unversioned mod folder in an existing mods directory. */
  public async createMod(mod_name: string, version: string): Promise<void> {
    if (
      !mod_name ||
      mod_name.length > 100 ||
      mod_name.startsWith('.') ||
      mod_name === 'node_modules' ||
      path.basename(mod_name) !== mod_name ||
      path.win32.basename(mod_name) !== mod_name ||
      (process.platform === 'win32' && /[. ]$/.test(mod_name))
    ) {
      throw new Error(`Invalid mod name: ${mod_name}`);
    }
    if (
      !/^\d+\.\d+\.\d+$/.test(version) ||
      version.split('.').some((part) => Number(part) > 65535)
    ) {
      throw new Error(`Invalid mod version: ${version}`);
    }

    if (await this.hasAny(mod_name)) {
      throw new Error(`Mod already exists: ${mod_name}`);
    }
    const mod_path = path.resolve(this.path, mod_name);
    await fsp.mkdir(mod_path);
    await fsp.writeFile(
      path.join(mod_path, 'info.json'),
      JSON.stringify(createMinimalModInfo(mod_name, version), null, 2) + '\n',
      { flag: 'wx' },
    );
  }
}
