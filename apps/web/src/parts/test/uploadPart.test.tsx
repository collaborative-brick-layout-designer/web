// Upload a custom part, for yourself and for a club: the files go up as
// they are. An XML with words outside Latin letters made the Upload button
// do nothing, and accents arrived garbled.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { OrgUploadPartDialog } from '../../orgs/OrgAdminPage';
import { UploadPartDialog } from '../UploadPartDialog';

const XML = '<part><Description><en>Bridge – large</en><fr>Pont à fermes</fr><ja>橋</ja></Description></part>';
let sent: Record<string, unknown>[];
beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'p1' }), { status: 201 });
    }
    const out: Record<string, unknown> = { '/api/orgs': { orgs: [] }, '/api/parts/catalog': { parts: [] }, '/api/auth/me': { user: { id: 'u1' } } };
    return new Response(JSON.stringify(out[input] ?? {}), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const file = (name: string, type: string, bytes: Uint8Array<ArrayBuffer>) => {
  const f = new File([bytes], name, { type });
  // (jsdom's File has neither.)
  Object.defineProperty(f, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  Object.defineProperty(f, 'text', { value: async () => new TextDecoder().decode(bytes) });
  return f;
};

describe('uploading a part', () => {
  it.each([
    ['yours', <UploadPartDialog key="mine" onClose={() => undefined} />, 'Upload custom part'],
    ['a club’s', <OrgUploadPartDialog key="club" slug="arklug" onClose={() => undefined} />, 'Upload a club part'],
  ])('%s: the XML arrives byte for byte, in any alphabet', async (_who, dialog, name) => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>{dialog}</MemoryRouter>
      </QueryClientProvider>,
    );
    const form = screen.getByRole('heading', { name }).closest('form')!;
    fireEvent.change(screen.getByLabelText('Part XML'), { target: { files: [file('bridge.xml', 'text/xml', new TextEncoder().encode(XML))] } });
    fireEvent.change(screen.getByLabelText('Sprite (gif or png)'), { target: { files: [file('bridge.png', 'image/png', new Uint8Array([137, 80, 78, 71]))] } });
    await waitFor(() => expect((screen.getByLabelText('Part number') as HTMLInputElement).value).toBe('bridge'));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Bridge' } });
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(new TextDecoder().decode(Uint8Array.from(atob(String(sent[0]!.xmlBase64)), (c) => c.charCodeAt(0)))).toBe(XML);
    expect(sent[0]!.spriteBase64).toBe(btoa('\x89PNG'));
  });
});
