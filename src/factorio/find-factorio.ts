import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Get the library folders known to a Steam install, including the install itself. */
async function getSteamLibraries(steamRoot: string): Promise<string[]> {
  try {
    const vdf = await fsp.readFile(
      path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
      'utf8',
    );
    const libraries = Array.from(vdf.matchAll(/"path"\s+"((?:\\.|[^"\\])*)"/g), (match) =>
      match[1]!.replace(/\\(.)/g, '$1'),
    );
    return [steamRoot, ...libraries];
  } catch {
    return [steamRoot];
  }
}

/** Search common Steam and standalone install locations for the Factorio binary. */
export async function findFactorioBinaryPath(): Promise<string | undefined> {
  const home = os.homedir();
  let steamRoots: string[];
  let binaryInInstall: string;
  let standaloneInstalls: string[];

  switch (os.platform()) {
    case 'win32': {
      const programFiles = [
        process.env['ProgramFiles(x86)'],
        process.env['ProgramFiles'],
      ].filter((dir) => dir !== undefined);
      steamRoots = programFiles.map((dir) => path.join(dir, 'Steam'));
      binaryInInstall = 'bin/x64/factorio.exe';
      standaloneInstalls = programFiles.map((dir) => path.join(dir, 'Factorio'));
      break;
    }
    case 'darwin':
      steamRoots = [path.join(home, 'Library/Application Support/Steam')];
      binaryInInstall = 'factorio.app/Contents/MacOS/factorio';
      // The standalone app bundle sits directly in an Applications folder
      standaloneInstalls = ['/Applications', path.join(home, 'Applications')];
      break;
    case 'linux':
      steamRoots = [
        '.steam/steam',
        '.local/share/Steam',
        '.steam/debian-installation',
        '.var/app/com.valvesoftware.Steam/.local/share/Steam', // Flatpak
        'snap/steam/common/.local/share/Steam',
      ].map((dir) => path.join(home, dir));
      binaryInInstall = 'bin/x64/factorio';
      standaloneInstalls = [path.join(home, 'factorio'), '/opt/factorio'];
      break;
    default:
      return undefined;
  }

  const libraries = (await Promise.all(steamRoots.map(getSteamLibraries))).flat();
  const installs = [
    ...libraries.map((dir) => path.join(dir, 'steamapps/common/Factorio')),
    ...standaloneInstalls,
  ];

  for (const install of installs) {
    const candidate = path.join(install, binaryInInstall);
    try {
      if ((await fsp.stat(candidate)).isFile()) {
        return candidate;
      }
    } catch {
      // Not installed here; try the next location
    }
  }
  return undefined;
}
