// Info.json structure for Factorio mods

import * as path from 'node:path';
import * as fsp from 'node:fs/promises';

/** Contents of a mod's `info.json` file */
export interface ModInfo {
  name: string;
  version: string;
  factorio_version: string;
  title: string;
  author: string;
  homepage?: string;
  contact?: string;
  description?: string;
  dependencies?: string[];
}

/** Given a mod's directory (where its info.json lives), check if it is a valid mod directory possibly matching the given name and version */
export async function checkIsValidModDir(
  modPath: string,
  matchName: string | undefined,
  matchVersion: string | undefined,
) {
  const modInfoPath = path.resolve(modPath, 'info.json');
  try {
    const jsonstr = await fsp.readFile(modInfoPath, 'utf8');
    if (jsonstr) {
      const modinfo: ModInfo = JSON.parse(jsonstr);
      if (matchName && modinfo.name !== matchName) {
        return false;
      }
      if (matchVersion && modinfo.version !== matchVersion) {
        return false;
      }
      return true;
    }
  } catch (error) {}
  return false;
}

export function createMinimalModInfo(name: string, version: string): ModInfo {
  return {
    name,
    version,
    factorio_version: '2.1',
    title: name,
    author: 'anonymous',
  };
}
