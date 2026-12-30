import {
  createFactorioInstance,
  createModdedFactorioInstance,
  type FactorioInstanceModded,
} from './factorio/factorio-instance.ts';
import { ModsDir } from './factorio/mods-dir.js';
import * as fsp from 'node:fs/promises';
import * as path from 'path';
import * as os from 'os';
import { ConfigIni } from './factorio/config-ini.ts';

interface CleanroomTemplate {
  factorio: FactorioInstanceModded;
  base_mods_dir: ModsDir;
}

async function createCleanroomTemplate(
  binary_path: string,
): Promise<CleanroomTemplate> {
  const factorio_base = await createFactorioInstance(binary_path, true);
  const factorio_modded = await createModdedFactorioInstance(
    factorio_base,
    false,
  );
  const mods_dir = new ModsDir(factorio_modded.getModsPath());
  return {
    factorio: factorio_modded,
    base_mods_dir: mods_dir,
  };
}

export class Cleanroom {
  template: CleanroomTemplate;
  private _factorio: FactorioInstanceModded | undefined;
  private _tmpdir: string | undefined;

  constructor(template: CleanroomTemplate) {
    this.template = template;
  }

  get factorio(): FactorioInstanceModded {
    if (!this._factorio) {
      throw new Error('Cleanroom has not been set up.');
    }
    return this._factorio;
  }

  async setup() {
    // Create a temporary directory for the cleanroom setup
    const tmpdir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cleanroom-'));
    this._tmpdir = tmpdir;

    // Create subdirs
    const mods_dir_path = path.join(tmpdir, 'mods');
    await fsp.mkdir(mods_dir_path, { recursive: true });
    const out_dir_path = path.join(tmpdir, 'out');
    await fsp.mkdir(out_dir_path, { recursive: true });

    // Create a config ini in the temporary directory
    const config_ini_path = path.join(tmpdir, 'config.ini');
    const config_ini = new ConfigIni(config_ini_path, false);
    // TODO: saner way to set defaults here
    config_ini.set('path', 'read-data', '__PATH__system-read-data__');
    config_ini.set('path', 'write-data', out_dir_path);
    config_ini.set('general', 'locale', 'auto');
    config_ini.set('other', 'enable-blueprint-storage-cloud-sync', 'false');
    await config_ini.save();
  }

  async teardown() {}
}
