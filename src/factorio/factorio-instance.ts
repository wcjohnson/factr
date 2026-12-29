import { ModList } from './mod-list.ts';
import { execa } from 'execa';
import * as path from 'path';
import * as os from 'os';
import * as ini from 'ini';
import * as fsp from 'node:fs/promises';
import { ConfigIni } from './config-ini.js';
import {
  replacePathCookies,
  getDefaultConfigPath,
} from './util/system-paths.js';
import type { ModSettings } from './mod-settings.ts';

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

  public async run(args: string[] = []) {
    return execa(this.binary_path, args, {
      env: { ...process.env, SteamAppId: '427520' },
    });
  }
}

export class FactorioInstanceModded extends FactorioInstance {
  mods: ModList;
  mod_settings: ModSettings;

  constructor(
    base_instance: FactorioInstance,
    mods: ModList,
    mod_settings: ModSettings,
  ) {
    super(base_instance.binary_path, base_instance.config_ini);
    this.mods = mods;
    this.mod_settings = mod_settings;
  }

  public override async run(args: string[] = []) {
    return super.run([...args, '--mod-directory', this.mods.mod_path]);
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
