import { describe, expect, it } from 'vitest';
import { mediaBaseFor, parseMediaUrl } from './media-url';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('media URLs', () => {
  it('round-trips a project file through the base URL', () => {
    const url = mediaBaseFor('prj_abc', TOKEN) + ['recordings', 'r 1', 'screen.mp4'].map(encodeURIComponent).join('/');
    expect(parseMediaUrl(url, TOKEN)).toEqual({ projectId: 'prj_abc', rel: 'recordings/r 1/screen.mp4' });
  });

  it('refuses a URL without the token of this run', () => {
    expect(parseMediaUrl('momotombo-media://prj_abc/project.json', TOKEN)).toBeNull();
    expect(parseMediaUrl(`momotombo-media://prj_abc/${'0'.repeat(32)}/project.json`, TOKEN)).toBeNull();
    expect(parseMediaUrl(`momotombo-media://prj_abc/${TOKEN}`, TOKEN)).toBeNull();
  });
});
