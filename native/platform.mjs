import {homedir} from 'node:os';
import {join, win32} from 'node:path';

// Per-user data folders for the local connectors on macOS and Windows.
export function dataRoot({platform = process.platform, env = process.env, home = homedir()} = {}) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  return env.XDG_DATA_HOME || join(home, '.local', 'share');
}

const pathFor = platform => platform === 'win32' ? win32.join : join;

// macOS keeps the folder used since the first release so existing sign-ins stay valid.
export function chatgptDirectory(options = {}) {
  const platform = options.platform ?? process.platform;
  return pathFor(platform)(dataRoot(options), platform === 'darwin' ? '拾帧' : 'Shizhen', 'ChatGPT');
}

export function creatorProfile(channel, options = {}) {
  return pathFor(options.platform ?? process.platform)(dataRoot(options), 'Shizhen', 'CreatorProfiles', channel);
}

// Windows reports synthetic owner and mode bits. Its per-user AppData folder already limits access.
export function ownedByUser(stat, platform = process.platform) {
  return platform === 'win32' || typeof process.getuid !== 'function' || stat.uid === process.getuid();
}

export function privateToUser(stat, platform = process.platform) {
  return platform === 'win32' || !(stat.mode & 0o077);
}
