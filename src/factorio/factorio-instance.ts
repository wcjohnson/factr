import { ModList } from './mod-list.ts';

export class FactorioInstance {
  binary_path: string;
  mod_path: string;
  mod_list: ModList;

  constructor(binary_path: string, mod_path: string) {
    this.binary_path = binary_path;
    this.mod_path = mod_path;
    this.mod_list = new ModList(mod_path);
  }
}
