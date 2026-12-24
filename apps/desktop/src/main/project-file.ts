import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseProject, serializeProject, type Project } from '@momotombo/project-model';
import { PROJECT_FILE } from '../shared/brand';
import { exists, writeFileAtomic } from './fsutil';

export const BACKUPS_KEPT = 5;
const BACKUP_DIR = join('cache', 'backups');
const BACKUP_NAME = /^project-(\d{9})-.*\.json$/;

export class WriteConflictError extends Error {}

export function readProjectText(dir: string): Promise<string> {
  return readFile(join(dir, PROJECT_FILE), 'utf8');
}

export function validatedProjectText(project: Project): string {
  return serializeProject(parseProject(JSON.parse(serializeProject(project))));
}

/** Makes the folder of a new project, named after it, with its media and cache folders. project.json is still to be written. */
export async function makeProjectDir(root: string, project: Project): Promise<string> {
  const safe =
    project.name
      .replace(/[^\p{L}\p{N} ._-]+/gu, '')
      .trim()
      .slice(0, 60) || 'Proyecto';
  const base = join(root, `${safe} ${project.id.slice(4, 12)}`);
  let dir = base;
  let n = 2;
  while (await exists(dir)) dir = `${base}-${n++}`;
  await mkdir(join(dir, 'media'), { recursive: true });
  await mkdir(join(dir, 'cache'), { recursive: true });
  return dir;
}

export function backupDir(dir: string): string {
  return join(dir, BACKUP_DIR);
}

async function keepBackupHistory(dir: string, previous: string): Promise<void> {
  const history = backupDir(dir);
  const existing = (await readdir(history).catch(() => [])).filter((n) => BACKUP_NAME.test(n)).sort();
  const next = existing.length ? Number(BACKUP_NAME.exec(existing.at(-1)!)![1]) + 1 : 1;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeFileAtomic(join(history, `project-${String(next).padStart(9, '0')}-${stamp}.json`), previous);
  const old = [...existing, 'new'].slice(0, -BACKUPS_KEPT);
  await Promise.all(old.map((n) => rm(join(history, n), { force: true })));
}

export function writeNewProjectText(dir: string, text: string): Promise<void> {
  return writeFileAtomic(join(dir, PROJECT_FILE), text);
}

export async function writeProjectTextKeepingBackup(dir: string, text: string): Promise<void> {
  const file = join(dir, PROJECT_FILE);
  const previous = await readFile(file).catch(() => null);
  if (previous) await writeFileAtomic(`${file}.bak`, previous);
  await writeFileAtomic(file, text);
}

async function writeSynced(path: string, text: string): Promise<void> {
  const fh = await open(path, 'w');
  try {
    await fh.writeFile(text);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** The editor takes no lock: the new text is synced before the last check so that only the rename is left in the race window. */
export async function writeProjectTextIfUnchanged(dir: string, expected: string, text: string): Promise<void> {
  const file = join(dir, PROJECT_FILE);
  const conflict = () =>
    new WriteConflictError('The project changed at the same time (probably saved by the editor). Nothing was written; run the command again.');
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeSynced(tmp, text);
    if ((await readProjectText(dir)) !== expected) throw conflict();
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
  await writeFileAtomic(`${file}.bak`, expected);
  await keepBackupHistory(dir, expected);
}
