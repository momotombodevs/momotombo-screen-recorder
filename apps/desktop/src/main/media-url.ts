import { MEDIA_SCHEME } from '../shared/brand';

export function mediaBaseFor(projectId: string, token: string): string {
  return `${MEDIA_SCHEME}://${projectId}/${token}/`;
}

export function parseMediaUrl(raw: string, token: string): { projectId: string; rel: string } | null {
  const url = new URL(raw);
  const projectId = url.hostname.startsWith('prj_') ? url.hostname : decodeURIComponent(url.host);
  const path = url.pathname.replace(/^\/+/, '');
  const slash = path.indexOf('/');
  if (slash < 0 || path.slice(0, slash) !== token) return null;
  return { projectId, rel: decodeURIComponent(path.slice(slash + 1)) };
}
