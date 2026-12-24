import { join } from 'node:path';
import { app } from 'electron';
import { repositoryHelperPath, type HelperName } from './helper-folders';

/** Where a helper is: resources/bin in a package, its own bin folder in the repository. It may be missing (not built). */
export function helperPath(name: HelperName): string {
  return app.isPackaged ? join(process.resourcesPath, 'bin', name) : repositoryHelperPath(app.getAppPath(), name);
}
