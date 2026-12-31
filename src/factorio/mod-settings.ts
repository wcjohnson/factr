// Based on Factorio Modding Toolkit: src/ModSettings/ModSettings.ts

import type { PropertyTreeData } from './util/PropertyTree.ts';
import { PropertyTreeType, loadPTree, savePTree } from './util/PropertyTree.ts';
import { BufferStream } from './util/BufferStream.ts';
import { MapVersion } from './util/MapVersion.ts';
import assert from 'assert';
import * as fsp from 'node:fs/promises';

export const DEFAULT_MAP_VERSION = new MapVersion(2, 1, 28, 4, 0);

export type ModSettingsScopeName =
  'startup' | 'runtime-global' | 'runtime-per-user';

const ModSettingsScopeNames = [
  'startup',
  'runtime-global',
  'runtime-per-user',
] as ModSettingsScopeName[];

export type ModSettingsValue<inttype = bigint> =
  | { type: 'string'; value: string }
  | { type: 'number'; value: number }
  | { type: 'int'; value: inttype }
  | { type: 'bool'; value: boolean }
  | { type: 'color'; value: { r: number; g: number; b: number; a: number } };

export type ModSettingsScope = {
  [k: string]: ModSettingsValue;
};

export type ModSettingsData = {
  [k in ModSettingsScopeName]: ModSettingsScope;
};

export type ModSetting = {
  scope: ModSettingsScopeName;
  name: string;
  value: ModSettingsValue<string> | { type: 'none'; value?: undefined };
};

export class ModSettings {
  version: MapVersion;
  settings: ModSettingsData;
  readonly path: string;
  private _loaded: boolean;

  constructor(path: string) {
    this.path = path;
    this.version = DEFAULT_MAP_VERSION;
    this.settings = {
      ['startup']: {},
      ['runtime-global']: {},
      ['runtime-per-user']: {},
    };
    this._loaded = false;
  }

  private setFromBufferStream(b: BufferStream) {
    this.version = MapVersion.load(b.read(9));
    const tree = loadPTree(b);
    assert(tree.type === PropertyTreeType.dictionary);
    const loading: ModSettingsData = {
      ['startup']: {},
      ['runtime-global']: {},
      ['runtime-per-user']: {},
    };
    for (const scopename of ModSettingsScopeNames) {
      const treescope: PropertyTreeData = tree.value[scopename]!;
      assert(treescope.type === PropertyTreeType.dictionary);
      const loadingscope: ModSettingsScope = loading[scopename];
      for (const key in treescope.value) {
        const wrapper: PropertyTreeData = treescope.value[key]!;
        assert(wrapper.type === PropertyTreeType.dictionary);
        const element = wrapper.value['value']!;
        switch (element.type) {
          case PropertyTreeType.string:
            loadingscope[key] = {
              type: 'string',
              value: element.value,
            };
            break;
          case PropertyTreeType.number:
            loadingscope[key] = {
              type: 'number',
              value: element.value,
            };
            break;
          case PropertyTreeType.signedinteger:
            loadingscope[key] = {
              type: 'int',
              value: element.value,
            };
            break;
          case PropertyTreeType.bool:
            loadingscope[key] = {
              type: 'bool',
              value: element.value,
            };
            break;
          case PropertyTreeType.dictionary:
            // real loading would know the setting prototype to know what to load
            // i don't, so just see if it matches any known type!
            const value = element.value;
            if (
              'r' in value &&
              value.r.type === PropertyTreeType.number &&
              'g' in value &&
              value.g.type === PropertyTreeType.number &&
              'b' in value &&
              value.b.type === PropertyTreeType.number &&
              'a' in value &&
              value.a.type === PropertyTreeType.number
            ) {
              loadingscope[key] = {
                type: 'color',
                value: {
                  r: value.r.value,
                  g: value.g.value,
                  b: value.b.value,
                  a: value.a.value,
                },
              };
            } else {
              throw new Error(
                `Dictionary value in ModSettings Tree does not match any known structure at ${scopename} ${key}`,
              );
            }
            break;

          default:
            throw new Error(
              `Unexpected type in ModSettings Tree: ${element.type}`,
            );
        }
      }
    }
    this.settings = loading;
  }

  private toBuffer(): Buffer {
    if (this.version === undefined) {
      throw new Error('Cannot save ModSettings without a version');
    }

    const tree: PropertyTreeData = {
      type: PropertyTreeType.dictionary,
      value: {},
    };
    for (const scopename of ModSettingsScopeNames) {
      const scope = this.settings[scopename];
      const treescope: PropertyTreeData = {
        type: PropertyTreeType.dictionary,
        value: {},
      };
      tree.value[scopename] = treescope;
      for (const key in scope) {
        const element = scope[key]!;
        switch (element.type) {
          case 'string':
            treescope.value[key] = {
              type: PropertyTreeType.dictionary,
              value: {
                value: {
                  type: PropertyTreeType.string,
                  value: element.value,
                },
              },
            };
            break;
          case 'bool':
            treescope.value[key] = {
              type: PropertyTreeType.dictionary,
              value: {
                value: {
                  type: PropertyTreeType.bool,
                  value: element.value,
                },
              },
            };
            break;
          case 'int':
            treescope.value[key] = {
              type: PropertyTreeType.dictionary,
              value: {
                value: {
                  type: PropertyTreeType.signedinteger,
                  value: element.value,
                },
              },
            };
            break;
          case 'number':
            treescope.value[key] = {
              type: PropertyTreeType.dictionary,
              value: {
                value: {
                  type: PropertyTreeType.number,
                  value: element.value,
                },
              },
            };
            break;
          case 'color':
            treescope.value[key] = {
              type: PropertyTreeType.dictionary,
              value: {
                value: {
                  type: PropertyTreeType.dictionary,
                  value: {
                    r: {
                      type: PropertyTreeType.number,
                      value: element.value.r,
                    },
                    g: {
                      type: PropertyTreeType.number,
                      value: element.value.g,
                    },
                    b: {
                      type: PropertyTreeType.number,
                      value: element.value.b,
                    },
                    a: {
                      type: PropertyTreeType.number,
                      value: element.value.a,
                    },
                  },
                },
              },
            };
            break;

          default:
            break;
        }
      }
    }

    return Buffer.concat([this.version.save(), savePTree(tree)]);
  }

  async load() {
    try {
      const buffer = await fsp.readFile(this.path);
      const stream = new BufferStream(buffer);
      this.setFromBufferStream(stream);
      this._loaded = true;
      return true;
    } catch {
      this._loaded = false;
    }
    return false;
  }

  async save() {
    await fsp.writeFile(this.path, this.toBuffer());
  }

  set(type: ModSettingsScopeName, key: string, value?: ModSettingsValue) {
    if (value === undefined) {
      delete this.settings[type][key];
    } else {
      this.settings[type][key] = value;
    }
  }

  get(type: ModSettingsScopeName, key: string): ModSettingsValue | undefined {
    return this.settings[type][key];
  }

  *list() {
    for (const scope in this.settings) {
      for (const setting in this.settings[scope as ModSettingsScopeName]) {
        const value = this.settings[scope as ModSettingsScopeName][setting]!;
        yield {
          scope: scope,
          setting: setting,
          value: value.value,
        };
      }
    }
  }
}
