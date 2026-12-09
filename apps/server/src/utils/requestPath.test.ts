import { describe, expect, it } from 'vitest';
import { isApiOrSocketPath, isApiPath, isPartsPath, isSocketPath, canonicalPath, pathStartsWith } from './requestPath.js';
import { isCrossSiteWrite } from './crossSite.js';
import { isSandboxedPath } from './securityHeaders.js';
import { isOwnSignOut, isPublicPartFile } from '../auth/cookie.js';

describe('request path helpers', () => {
  it('treat every spelling of a prefix the way the router does', () => {
    for (const u of ['/api/me', '/%61pi/me', '/%61%70%69/me', '/api/me?x=1', '/%61pi/me?x=1']) {
      expect(isApiPath(u), u).toBe(true);
      expect(isApiOrSocketPath(u), u).toBe(true);
      expect(isSandboxedPath(u), u).toBe(true);
    }
    for (const u of ['/ws/layout/1', '/%77s/layout/1', '/%77%73/layout/1?a=b']) {
      expect(isSocketPath(u), u).toBe(true);
      expect(isApiOrSocketPath(u), u).toBe(true);
    }
    for (const u of ['/parts/a.gif', '/%70arts/a.gif']) {
      expect(isPartsPath(u), u).toBe(true);
      expect(isPublicPartFile({ method: 'GET', url: u }), u).toBe(true);
    }
    for (const u of ['/', '/layouts/1', '/assets/api/x', '/apix', '/?next=/api/']) {
      expect(isApiOrSocketPath(u), u).toBe(false);
    }
  });

  it('survive a malformed escape', () => {
    expect(isApiPath('/api/%zz')).toBe(true);
    expect(isApiPath('/%zzapi/x')).toBe(false);
    expect(canonicalPath('/%E0%A4%A')).toBe('/%E0%A4%A');
  });

  it('gives the decoded path for exact comparisons and the sign-out check', () => {
    expect(canonicalPath('/%61pi/tokens/current?x=1')).toBe('/api/tokens/current');
    expect(isOwnSignOut({ method: 'DELETE', url: '/%61pi/tokens/current' })).toBe(true);
    expect(isOwnSignOut({ method: 'GET', url: '/%61pi/tokens/current' })).toBe(false);
    expect(pathStartsWith('/%61pi/auth/x', '/api/auth/')).toBe(true);
  });

  it('is what the cross-site write guard uses', () => {
    expect(isCrossSiteWrite({ method: 'POST', url: '/%61pi/orgs', headers: { origin: 'https://evil.example' } }, 'https://site.example')).toBe(true);
  });
});
