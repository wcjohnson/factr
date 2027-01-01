import { ModList } from './mod-list.ts';
import { spawn } from '../util/spawn.ts';
import * as path from 'path';
import * as os from 'os';
import * as ini from 'ini';
import * as fsp from 'node:fs/promises';
import { ConfigIni } from './config-ini.ts';
import {
  replacePathCookies,
  getDefaultConfigPath,
} from './util/system-paths.ts';
import { ModSettings } from './mod-settings.ts';
import { ModsDir } from './mods-dir.ts';

export class FactorioInstance {
  readonly binary_path: string;
  readonly config_ini: ConfigIni;
  readonly read_data_path: string;
  readonly write_data_path: string;

  constructor(binary_path: string, config_ini: ConfigIni) {
    this.binary_path = binary_path;
    this.config_ini = config_ini;
    this.read_data_path = replacePathCookies(
      binary_path,
      this.config_ini.getRequired('path', 'read-data') as string,
    );
    this.write_data_path = replacePathCookies(
      binary_path,
      this.config_ini.getRequired('path', 'write-data') as string,
    );
  }

  public async validate(): Promise<void> {
    if (!this.config_ini.isLoaded()) {
      throw new Error(
        `FactorioInstance(${this.binary_path}).validate: Config INI is not loaded`,
      );
    }

    // Binary path must exist and be executable
    try {
      await fsp.access(this.binary_path, fsp.constants.X_OK);
    } catch {
      throw new Error(
        `FactorioInstance(${this.binary_path}).validate: Binary path is not accessible or executable`,
      );
    }

    // Read/write data paths must exist and be directories
    try {
      const readStats = await fsp.stat(this.read_data_path);
      if (!readStats.isDirectory()) {
        throw new Error();
      }
    } catch {
      throw new Error(
        `FactorioInstance(${this.binary_path}).validate: Read data path '${this.read_data_path}' is not accessible or not a directory`,
      );
    }

    try {
      const writeStats = await fsp.stat(this.write_data_path);
      if (!writeStats.isDirectory()) {
        throw new Error();
      }
    } catch {
      throw new Error(
        `FactorioInstance(${this.binary_path}).validate: Write data path '${this.write_data_path}' is not accessible or not a directory`,
      );
    }
  }

  /** Get the Factorio version by running the binary with the --version flag */
  public async getFactorioVersion(): Promise<string> {
    const { stdout } = await this.run(['--version']);

    const version = stdout?.match(/^Version: ([0-9\.]+) /m);
    if (version && version[1]) {
      return version[1];
    }

    throw new Error('Unable to determine Factorio version');
  }

  /** Run Factorio, capturing stdout and retaining diagnostics on failure. */
  public async run(
    args: string[] = [],
    onSpawn?: () => void,
    timeout?: number,
    signal?: AbortSignal,
    maxOutputBytes?: number,
  ) {
    return spawn(
      this.binary_path,
      ['--config', this.config_ini.path, ...args],
      { ...process.env, SteamAppId: '427520' },
      onSpawn,
      timeout,
      signal,
      maxOutputBytes,
    );
  }

  public getModsPath(): string {
    return path.posix.normalize(path.resolve(this.write_data_path, 'mods'));
  }
}

export class FactorioInstanceModded extends FactorioInstance {
  mod_list: ModList;
  mod_settings: ModSettings;
  mods_dir: ModsDir;

  constructor(
    base_instance: FactorioInstance,
    mod_list: ModList,
    mod_settings: ModSettings,
  ) {
    super(base_instance.binary_path, base_instance.config_ini);
    this.mod_list = mod_list;
    this.mod_settings = mod_settings;
    this.mods_dir = new ModsDir(this.getModsPath());
  }

  public override async run(
    args: string[] = [],
    onSpawn?: () => void,
    timeout?: number,
    signal?: AbortSignal,
    maxOutputBytes?: number,
  ) {
    return super.run(
      [...args, '--mod-directory', this.mod_list.path],
      onSpawn,
      timeout,
      signal,
      maxOutputBytes,
    );
  }

  public override getModsPath(): string {
    return path.posix.normalize(path.resolve(this.mod_list.path));
  }
}

export async function createFactorioInstance(
  binary_path: string,
  read_only_config: boolean,
  override_config_ini_path?: string,
): Promise<FactorioInstance> {
  const config_ini_path =
    override_config_ini_path ?? (await getDefaultConfigPath(binary_path));
  const config_ini = new ConfigIni(config_ini_path, read_only_config);
  await config_ini.load(true);
  return new FactorioInstance(binary_path, config_ini);
}

export async function createModdedFactorioInstance(
  base_instance: FactorioInstance,
  fail_on_missing_files?: boolean,
  override_mods_path?: string,
): Promise<FactorioInstanceModded> {
  const mods_path = override_mods_path ?? base_instance.getModsPath();

  const mod_list = new ModList(mods_path);
  const mod_settings = new ModSettings(path.resolve(mods_path, 'mod-settings.dat'));
  const [list_loaded, settings_loaded] = await Promise.all([
    mod_list.load(),
    mod_settings.load(),
  ]);
  if (fail_on_missing_files && !list_loaded) {
    throw new Error(`Mod list not found at ${mods_path}`);
  }

  if (fail_on_missing_files && !settings_loaded) {
    throw new Error(`Mod settings not found at ${mods_path}`);
  }

  return new FactorioInstanceModded(base_instance, mod_list, mod_settings);
}
