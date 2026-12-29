// Some code from FMTK: src/ModManager.ts

import type { ModInfo } from './mod-info.ts';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

export type ModCategory =
  | ''
  | 'general'
  | 'non-game-changing'
  | 'helper-mods'
  | 'transportation'
  | 'logistics'
  | 'utility'
  | 'balancing'
  | 'weapons'
  | 'enemies'
  | 'armor'
  | 'oil'
  | 'logistic-network'
  | 'circuit-network'
  | 'storage'
  | 'power-production'
  | 'manufacture'
  | 'blueprints'
  | 'cheats'
  | 'defense'
  | 'mining'
  | 'environment'
  | 'info'
  | 'trains'
  | 'big-mods'
  | 'scenarios'
  | 'mod-packs'
  | 'libraries';

export type ModLicense =
  | `default_${'mit' | 'gnugplv3' | 'gnulgplv3' | 'mozilla2' | 'apache2' | 'unlicense'}`
  | `custom_${string}`;

export interface ModPortalResult<Full extends boolean = false> {
  downloads_count: number;
  name: string;
  owner: string;
  releases: ModPortalRelease<Full>[];
  summary: string;
  title: string;
  category?: ModCategory;
  changelog: Full extends true ? string : never;
  created_at: Full extends true ? string : never;
  description: Full extends true ? string : never;
  github_path: Full extends true ? string : never;
  homepage: Full extends true ? string : never;
  tag: Full extends true ? ModCategory[] | undefined : never;
  images: Full extends true ? ModPortalImage[] : never;
}

export interface ModPortalImage {
  id: string;
  thumbnail: string;
  url: string;
}

export interface ModPortalRelease<Full extends boolean> {
  download_url: string;
  file_name: string;
  info_json: Pick<
    ModInfo,
    'factorio_version' | (Full extends true ? 'dependencies' : never)
  >;
  released_at: string;
  version: string;
  sha1: string;
}

type AccessToken = { username: string; token: string };

type CredentialPromptFunction = (
  username?: string,
) => Promise<{ username: string; password: string }>;

export interface ModPortalOptions {
  /** Path to the player data JSON file */
  playerDataPath?: string;
  /** Function to prompt for credentials if needed */
  prompt: CredentialPromptFunction;
  /** Directly-provided access token */
  accessToken?: AccessToken;
  /** Path to mods dir; must be given when installing mods. */
  modsPath?: string;
  /** Whether to force install mods from the portal even if it is already installed in the given dir. */
  forceInstall?: boolean;
}

/** Get information about a mod from the Factorio Mod Portal */
export async function getModInfo(
  name: string,
  full: true,
): Promise<ModPortalResult<true>>;
export async function getModInfo(
  name: string,
  full?: false,
): Promise<ModPortalResult<false>>;
export async function getModInfo(
  name: string,
  full?: boolean,
): Promise<ModPortalResult<boolean>> {
  const result = await fetch(
    `https://mods.factorio.com/api/mods/${name}${full ? '/full' : ''}`,
  );
  if (!result.ok) {
    throw new Error(result.statusText);
  }
  return result.json() as Promise<ModPortalResult<boolean>>;
}

type PlayerData = { ['service-username']: string; ['service-token']: string };

async function getAccessToken(options: ModPortalOptions): Promise<AccessToken> {
  if (options.accessToken) {
    return options.accessToken;
  }

  const { playerDataPath, prompt } = options;
  let playerdata: Partial<PlayerData> = {};
  let playerDataLoaded = false;
  if (playerDataPath) {
    try {
      const data = await fsp.readFile(playerDataPath, 'utf8');
      playerdata = JSON.parse(data);
      playerDataLoaded = true;
    } catch {
      // ignore errors
    }
  }

  if (playerdata['service-username'] && playerdata['service-token']) {
    return {
      username: playerdata['service-username'],
      token: playerdata['service-token'],
    };
  }

  const credentials = await prompt(playerdata['service-username']);
  const login_result = await fetch('https://auth.factorio.com/api-login', {
    method: 'POST',
    body: new URLSearchParams({
      username: credentials.username,
      password: credentials.password,
      api_version: '4',
      require_game_ownership: 'true',
    }),
  });
  if (!login_result.ok) {
    throw new Error(login_result.statusText);
  }
  const login_json = (await login_result.json()) as AccessToken;

  if (playerDataLoaded) {
    playerdata['service-username'] = login_json.username;
    playerdata['service-token'] = login_json.token;
    await fsp.writeFile(
      playerDataPath!,
      JSON.stringify(playerdata, null, 2),
      'utf8',
    );
  }

  return login_json;
}

/** Find the latest release of a mod on the Factorio mod portal */
export async function findLatestRelease(
  mod_name: string,
): Promise<{ name: string; version: string; download_url: string }> {
  const modinfo = await getModInfo(mod_name);
  const last_release = modinfo.releases[modinfo.releases.length - 1];
  if (!last_release) {
    throw new Error(`No mod portal releases found for mod ${mod_name}`);
  }
  return {
    name: mod_name,
    version: last_release.version,
    download_url: last_release.download_url,
  };
}

async function downloadLatestReleaseZip(
  name: string,
  options: ModPortalOptions,
) {
  const latest_release = await findLatestRelease(name);
  const access_token = await getAccessToken(options);
  const download = await fetch(
    `https://mods.factorio.com/${latest_release.download_url}?username=${access_token.username}&token=${access_token.token}`,
  );
  if (!download.ok) {
    throw new Error(download.statusText);
  }
  return {
    name: name,
    version: latest_release.version,
    zip: await download.bytes(),
  };
}

async function installModFromPortal(
  modPath: string,
  name: string,
  options: ModPortalOptions,
) {
  const release = await downloadLatestReleaseZip(name, options);
  await fsp.writeFile(
    path.resolve(modPath, `${name}_${release.version}.zip`),
    release.zip,
  );
}
