import {
  createFactorioInstance,
  createModdedFactorioInstance,
  type FactorioInstanceModded,
} from './factorio/factorio-instance.ts';
import * as fsp from 'node:fs/promises';
import * as path from 'path';
import * as os from 'os';
import { ConfigIni } from './factorio/config-ini.ts';
import { builtin_mods } from './factorio/mod-list.ts';
import { allSettledOrThrow } from './util/async.ts';

export class Cleanroom {
  base_factorio: FactorioInstanceModded;
  private _factorio: FactorioInstanceModded | undefined;
  private _tmpdir: string | undefined;

  constructor(base_factorio: FactorioInstanceModded) {
    this.base_factorio = base_factorio;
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
    const out_dir_path = path.join(tmpdir, 'out');

    // Create a config ini in the temporary directory
    const config_ini_path = path.join(tmpdir, 'config.ini');
    const config_ini = new ConfigIni(config_ini_path, false);
    // TODO: saner way to set defaults here
    config_ini.set('path', 'read-data', this.base_factorio.read_data_path);
    config_ini.set('path', 'write-data', out_dir_path);
    config_ini.set('general', 'locale', 'auto');
    config_ini.set('other', 'enable-blueprint-storage-cloud-sync', 'false');
    await allSettledOrThrow([
      fsp.mkdir(mods_dir_path, { recursive: true }),
      fsp.mkdir(out_dir_path, { recursive: true }),
      config_ini.save(),
    ]);

    const base = await createFactorioInstance(
      this.base_factorio.binary_path,
      false,
      config_ini_path,
    );
    this._factorio = await createModdedFactorioInstance(
      base,
      false,
      mods_dir_path,
    );
  }

  /** Install and enable a mod in this cleanroom; attempts to source the mod from the base Factorio installation's mod dir. */
  async installMod(mod_name: string, version?: string) {
    if (builtin_mods[mod_name]) {
      this.factorio.mod_list.set(mod_name, true, version);
      return true;
    }

    const [installed_mod, original_mod] = await Promise.all([
      this.factorio.mods_dir.has(mod_name),
      this.base_factorio.mods_dir.has(mod_name, version),
    ]);
    if (installed_mod) {
      throw new Error(
        `Mod ${mod_name} is already installed in the cleanroom. A single cleanroom may not have multiple instances of the same mod, even with different versions.`,
      );
    }
    if (!original_mod) {
      return false;
    }

    await this.factorio.mods_dir.link(original_mod);
    this.factorio.mod_list.set(mod_name, true, version);
    return true;
  }

  /** Remove the cleanroom without following links to installed mods. */
  async teardown() {
    if (!this._tmpdir) return;

    await fsp.rm(this._tmpdir, { recursive: true, force: true });
    this._tmpdir = undefined;
    this._factorio = undefined;
  }
}
