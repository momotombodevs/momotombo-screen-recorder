import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../shared/brand';
import { LEGACY_NAME, migrateLegacySettings } from './legacy-name';

let support = '';
let userData = '';
beforeEach(async () => {
  support = await mkdtemp(join(tmpdir(), 'momotombo-legacy-'));
  userData = join(support, APP_NAME);
});
afterEach(async () => {
  await rm(support, { recursive: true, force: true });
});

async function writeSettings(name: string, text: string): Promise<void> {
  await mkdir(join(support, name), { recursive: true });
  await writeFile(join(support, name, 'settings.json'), text);
}
const settings = (name: string) => readFile(join(support, name, 'settings.json'), 'utf8');

describe('settings from the earlier app name', () => {
  it('copies them once and leaves the old file in place', async () => {
    await writeSettings(LEGACY_NAME, '{"language":"es"}');
    expect(await migrateLegacySettings(userData)).toEqual({ from: join(support, LEGACY_NAME, 'settings.json'), to: join(userData, 'settings.json') });
    expect(await settings(APP_NAME)).toBe('{"language":"es"}');
    expect(await settings(LEGACY_NAME)).toBe('{"language":"es"}');
    expect(await migrateLegacySettings(userData)).toBeNull();
  });

  it('never overwrites settings the app already has', async () => {
    await writeSettings(LEGACY_NAME, '{"language":"es"}');
    await writeSettings(APP_NAME, '{"language":"en"}');
    expect(await migrateLegacySettings(userData)).toBeNull();
    expect(await settings(APP_NAME)).toBe('{"language":"en"}');
  });

  it('does nothing on a computer without the earlier app', async () => {
    expect(await migrateLegacySettings(userData)).toBeNull();
  });
});
