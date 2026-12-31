import * as fsp from 'node:fs/promises';
import * as ini from 'ini';

export type ConfigIniValue = string | boolean | null;

export type ConfigIniData = Record<string, Record<string, ConfigIniValue>>;

export class ConfigIni {
  readonly readOnly: boolean;
  readonly path: string;
  private _data: ConfigIniData;
  private _isLoaded: boolean;

  constructor(path: string, readOnly: boolean) {
    this.path = path;
    this.readOnly = readOnly;
    this._data = {};
    this._isLoaded = false;
  }

  public async load(insist: boolean): Promise<void> {
    try {
      const content = await fsp.readFile(this.path, 'utf-8');
      this._data = ini.parse(content);
      this._isLoaded = true;
    } catch (error) {
      if (insist) {
        throw error;
      }
      this._data = {};
      this._isLoaded = false;
    }
  }

  public isLoaded(): boolean {
    return this._isLoaded;
  }

  public async save(): Promise<void> {
    if (this.readOnly) {
      throw new Error('Cannot save read-only config');
    }
    const content = ini.stringify(this._data);
    await fsp.writeFile(this.path, content, 'utf-8');
  }

  public get(
    section: string,
    key: string,
  ): string | boolean | null | undefined {
    return this._data[section]?.[key];
  }

  public getRequired(section: string, key: string): string | boolean | null {
    const value = this.get(section, key);
    if (value === undefined) {
      throw new Error(`Required config value missing: [${section}] ${key}`);
    }
    return value;
  }

  public set(
    section: string,
    key: string,
    value: string | boolean | null,
  ): void {
    if (this.readOnly) {
      throw new Error('Cannot modify read-only config');
    }
    if (!this._data[section]) {
      this._data[section] = {};
    }
    this._data[section][key] = value;
  }
}
