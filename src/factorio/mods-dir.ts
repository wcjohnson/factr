import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import type { ModInfo } from './mod-info.ts';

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

export class ModsDir {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** Determine if the given mod exists in the vfs, insisting on a specific version. */
  public async hasVersion(mod_name: string, version: string) {
    let test_path = path.resolve(this.path, mod_name);
    let result = await probeModDir(test_path);
    if (result && result.info.version === version) {
      return {
        version: result.info.version,
        from: 'folder',
        path: test_path,
      };
    }

    test_path = path.resolve(this.path, `${mod_name}_${version}`);
    result = await probeModDir(test_path);
    if (result && result.info.version === version) {
      return {
        version: result.info.version,
        from: 'folder',
        path: test_path,
      };
    }

    test_path = path.resolve(this.path, `${mod_name}_${version}.zip`);
    try {
      await fsp.access(test_path);
      return {
        version: version!,
        from: 'zip',
        path: test_path,
      };
    } catch (error) {}

    return undefined;
  }

  /** Determine if a mod exists in the vfs, regardless of version */
  public async has(mod_name: string) {
    let test_path = path.resolve(this.path, mod_name);
    let result = await probeModDir(test_path);
    if (result) {
      return {
        version: result.info.version,
        from: 'folder',
        path: test_path,
      };
    }

    // TODO: any `.zip` file matching modname_version should be considered here.
    // TODO: any folder matching modname_version pattern should be considered here.

    return undefined;
  }
}
