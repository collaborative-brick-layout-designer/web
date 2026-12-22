// Admin lists: a page that a delete emptied goes back to the one before, a
// list that couldn't be fetched says so, and a part's picture of any size
// can be uploaded.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { GlobalPartsTab } from '../PartsTab';
import { ImportsTab } from '../ImportsTab';
import { PartLibrariesTab } from '../LibrariesTab';
import { UsersTab } from '../UsersTab';

let sent: { path: string; body: Record<string, unknown> }[];
let total: number;
let up: boolean;
beforeEach(() => {
  sent = [];
  total = 51;
  up = true;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://x');
    if (init?.method && init.method !== 'GET') {
      sent.push({ path: url.pathname, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (!up) return new Response('', { status: 503 });
    if (url.pathname === '/api/admin/global-parts') {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const n = Math.max(0, Math.min(50, total - offset));
      const parts = Array.from({ length: n }, (_, i) => ({ id: `p${offset + i}`, partNumber: `P${offset + i}`, displayName: `Part ${offset + i}`, category: 'Custom', spriteMime: 'image/png', createdAt: 0 }));
      return new Response(JSON.stringify({ total, parts }), { status: 200 });
    }
    if (url.pathname === '/api/admin/part-libraries') return new Response(JSON.stringify({ libraries: [], onDiskBaseParts: 0 }), { status: 200 });
    if (url.pathname === '/api/orgs') return new Response(JSON.stringify({ orgs: [] }), { status: 200 });
    if (url.pathname === '/api/parts/catalog') return new Response(JSON.stringify({ parts: [] }), { status: 200 });
    return new Response('{}', { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let qc: QueryClient;
function show(ui: ReactNode) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('admin lists', () => {
  it('go back a page when the last row of the last page is gone', async () => {
    show(<GlobalPartsTab />);
    await screen.findByText('P0');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('P50');
    total = 50;
    await qc.invalidateQueries({ queryKey: ['admin-global-parts'] });
    expect(await screen.findByText('P0')).toBeTruthy();
    expect(await screen.findByText('1–50 of 50')).toBeTruthy();
  });

  it('say when they couldn’t be fetched, instead of an empty table or “Loading” for good', async () => {
    up = false;
    show(<UsersTab selfId="u1" />);
    expect((await screen.findByTestId('load-failed')).textContent).toContain('The accounts couldn’t be loaded');
    cleanup();
    show(<ImportsTab />);
    expect((await screen.findByTestId('load-failed')).textContent).toContain('The import settings couldn’t be loaded');
  });

  it('a large part picture is uploaded (the button did nothing for one over about 120 KB)', async () => {
    const { container } = show(<GlobalPartsTab />);
    fireEvent.change(screen.getByLabelText('Part number'), { target: { value: 'BIG.1' } });
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Big plate' } });
    const file = (name: string, type: string, bytes: Uint8Array<ArrayBuffer>) => {
      const f = new File([bytes], name, { type });
      // (jsdom's File has neither.)
      Object.defineProperty(f, 'arrayBuffer', { value: async () => bytes.buffer });
      Object.defineProperty(f, 'text', { value: async () => new TextDecoder().decode(bytes) });
      return f;
    };
    fireEvent.change(screen.getByLabelText('Part XML (.xml)'), { target: { files: [file('big.xml', 'text/xml', new TextEncoder().encode('<part/>'))] } });
    fireEvent.change(screen.getByLabelText('Sprite file (.gif / .png)'), { target: { files: [file('big.png', 'image/png', new Uint8Array(600_000))] } });
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(sent.some((s) => String(s.body.spriteBase64).length === 800_000)).toBe(true));
  });

  it('a part pack’s zip of any real size is uploaded (“Maximum call stack size exceeded”)', async () => {
    show(<PartLibrariesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload a zip' }));
    fireEvent.change(screen.getByLabelText('Pack name'), { target: { value: 'Big pack' } });
    const zip = new File([new Uint8Array(900_000)], 'big.zip', { type: 'application/zip' });
    Object.defineProperty(zip, 'arrayBuffer', { value: async () => new ArrayBuffer(900_000) });
    const input = screen.getByLabelText('Zip file');
    fireEvent.change(input, { target: { files: [zip] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(sent.find((s) => s.path === '/api/admin/part-libraries')?.body).toMatchObject({ slug: 'big-pack' }));
    expect(String(sent[0]!.body.zipBase64)).toHaveLength(1_200_000);
  });
});
