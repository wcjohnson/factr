import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

export interface ModListEntry {
  name: string;
  enabled: boolean;
  version?: string;
}

export const builtin_mods = {
  ['base']: true,
  ['elevated-rails']: true,
  ['quality']: true,
  ['recycler']: true,
  ['space-age']: true,
} as Record<string, boolean>;

export class ModList {
  mods: ModListEntry[];
  mod_path: string;
  loaded: Promise<void>;

  constructor(mod_path: string) {
    this.mods = [];
    this.mod_path = mod_path;
    this.loaded = this.load();
  }

  public async load() {
    // Implement loading logic here, e.g., reading mod list from a file
    try {
      const data = await fsp.readFile(
        path.resolve(this.mod_path, './mod-list.json'),
        'utf8',
      );
      const json = JSON.parse(data);
      if (Array.isArray(json.mods)) {
        this.mods = json.mods;
      }
    } catch {
      this.mods = [];
    }
  }

  public async save() {
    const data = JSON.stringify({ mods: this.mods }, null, 2);
    await fsp.writeFile(
      path.resolve(this.mod_path, './mod-list.json'),
      data,
      'utf8',
    );
  }

  public set(name: string, enabled: boolean, version?: string) {
    const mod = this.mods.find((m) => m.name === name);
    if (mod) {
      mod.enabled = enabled;
      if (version !== undefined) {
        mod.version = version;
      }
    } else {
      if (version !== undefined) {
        this.mods.push({ name, enabled, version });
      } else {
        this.mods.push({ name, enabled });
      }
    }
  }

  public disableAll(include_builtins: boolean = false) {
    for (const mod of this.mods) {
      if (!include_builtins && builtin_mods[mod.name]) {
        continue;
      }
      mod.enabled = false;
    }
  }
}
