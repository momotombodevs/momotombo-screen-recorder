// Developer ID signing and notarization of the macOS package (package.mjs --sign,
// release-assets.mjs --notary-profile). Apple's own tools only: codesign, notarytool, stapler.
// Credentials never pass through here: the identity's key is in the keychain, and the notary
// password is stored there once by a person with `xcrun notarytool store-credentials <profile>`.
import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const APP = join(here, 'entitlements', 'app.plist');
const HELPER = join(here, 'entitlements', 'helper.plist');
/** Our own command-line helpers keep the identifiers their build.sh gives them. */
const OWN = {
  'momotombo-recorder': { identifier: 'dev.momotombo.recorder.recorder', entitlements: join(root, 'native', 'recorder-macos', 'entitlements.plist') },
  'momotombo-input': { identifier: 'dev.momotombo.recorder.input' },
  'momotombo-audio': { identifier: 'dev.momotombo.recorder.audio' },
};
const MACHO = new Set([0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

function isMachO(file) {
  const head = Buffer.alloc(4);
  const fd = openSync(file, 'r');
  try {
    return readSync(fd, head, 0, 4, 0) === 4 && MACHO.has(head.readUInt32BE(0));
  } finally {
    closeSync(fd);
  }
}

/** Every Mach-O file and nested bundle inside the app, deepest first (code signing goes inside out). */
export function nestedCode(bundle) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        walk(p);
        if (/\.(app|framework)$/.test(name)) found.push({ path: p, bundle: true });
      } else if (st.isFile() && isMachO(p)) found.push({ path: p, bundle: false });
    }
  };
  walk(join(bundle, 'Contents'));
  const main = join(bundle, 'Contents', 'MacOS') + sep; // signed with the app itself
  const depth = (p) => p.split(sep).length;
  return found.filter((f) => !f.path.startsWith(main)).sort((a, b) => depth(b.path) - depth(a.path));
}

/** The identifier and entitlements one nested item is signed with. */
export function signingOptions(path) {
  const name = basename(path);
  if (OWN[name]) return OWN[name];
  const helper = /Helper( \((?:GPU|Renderer|Plugin)\))?(?:\.app)?$/.exec(name);
  if (helper) return { entitlements: helper[1] ? HELPER : APP };
  return {};
}

export function signApp(bundle, identity) {
  const sign = (path, { identifier, entitlements } = {}) =>
    execFileSync(
      'codesign',
      [
        '--force',
        '--timestamp',
        '--options',
        'runtime',
        '--sign',
        identity,
        ...(identifier ? ['--identifier', identifier] : []),
        ...(entitlements ? ['--entitlements', entitlements] : []),
        path,
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
  for (const { path } of nestedCode(bundle)) sign(path, signingOptions(path));
  sign(bundle, { entitlements: APP });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
}

function submit(file, profile) {
  const answer = execFileSync('xcrun', ['notarytool', 'submit', file, '--keychain-profile', profile, '--wait', '--output-format', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const { id, status } = JSON.parse(answer);
  if (status !== 'Accepted')
    throw new Error(`Apple did not notarize ${basename(file)} (${status}). Details: xcrun notarytool log ${id} --keychain-profile ${profile}`);
}

/** Notarizes an app or disk image and staples Apple's ticket to it, so it opens offline too. */
export function notarize(path, profile) {
  if (path.endsWith('.app')) {
    const work = mkdtempSync(join(tmpdir(), 'momotombo-notary-'));
    try {
      const zip = join(work, 'app.zip');
      execFileSync('ditto', ['-c', '-k', '--keepParent', path, zip]);
      submit(zip, profile);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } else submit(path, profile);
  execFileSync('xcrun', ['stapler', 'staple', path], { stdio: 'inherit' });
}

/** What `codesign` and `stapler` say about a signed file: { authority, team, stapled }. */
export function signatureOf(path) {
  const run = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return null;
    }
  };
  // codesign writes the details to stderr.
  const text = run('sh', ['-c', 'codesign -dvv "$1" 2>&1', 'sh', path]) ?? '';
  return {
    authority: /^Authority=(.+)$/m.exec(text)?.[1] ?? null,
    team: /^TeamIdentifier=(?!not set)(.+)$/m.exec(text)?.[1] ?? null,
    stapled: run('xcrun', ['stapler', 'validate', path]) !== null,
  };
}
