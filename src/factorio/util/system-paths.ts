import * as os from 'node:os';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import * as ini from 'ini';

/** Get Factorio's default system write path. (NOTE: this can be overridden by config; this is only the default.) */
export function getDefaultSystemWritePath(): string {
  // windows: %appdata%/Factorio
  // linux: ~/.factorio
  // mac: ~/Library/Application Support/factorio
  if (os.platform() === 'win32') {
    return path.resolve(process.env.APPDATA!, 'Factorio');
  } else if (os.platform() === 'linux') {
    return path.resolve(os.homedir(), '.factorio');
  } else if (os.platform() === 'darwin') {
    return path.resolve(os.homedir(), 'Library/Application Support/factorio');
  } else {
    throw new Error('Unsupported platform');
  }
}

/** Get factorio's default system read (data) path. (NOTE: this can be overridden by config; this is only the default.) */
export function getDefaultSystemReadPath(binary_path: string): string {
  // linux: /usr/share/factorio
  // mac: factorioPath/../data
  // else (windows,linuxsteam): factorioPath/../../data
  if (os.platform() === 'linux') {
    return '/usr/share/factorio';
  } else if (os.platform() === 'darwin') {
    return path.resolve(path.dirname(binary_path), '../data');
  } else {
    return path.resolve(path.dirname(binary_path), '../../data');
  }
}

/** Substitute special Factorio path placeholders with actual paths */
export function replacePathCookies(
  binary_path: string,
  target_path: string,
): string {
  if (target_path.startsWith('__PATH__executable__')) {
    return path.join(
      path.dirname(binary_path),
      target_path.replace('__PATH__executable__', ''),
    );
  }

  if (target_path.startsWith('__PATH__system-write-data__')) {
    return path.join(
      getDefaultSystemWritePath(),
      target_path.replace('__PATH__system-write-data__', ''),
    );
  }

  if (target_path.startsWith('__PATH__system-read-data__')) {
    return path.join(
      getDefaultSystemReadPath(binary_path),
      target_path.replace('__PATH__system-read-data__', ''),
    );
  }

  return target_path;
}

/** Get the default location of config.ini by introspecting the given factorio binary */
export async function getDefaultConfigPath(
  binary_path: string,
): Promise<string> {
  // find config-path.cfg then config.ini and dataPath/modsPath defaults
  const cfgpath = path.resolve(
    path.dirname(binary_path),
    '../../config-path.cfg',
  );
  try {
    const configdata = ini.parse((await fsp.readFile(cfgpath)).toString());
    return path.resolve(
      replacePathCookies(binary_path, configdata['config-path']),
      './config.ini',
    );
  } catch (error) {}
  // try for a config.ini in systemwritepath
  return replacePathCookies(
    binary_path,
    '__PATH__system-write-data__/config/config.ini',
  );
}
