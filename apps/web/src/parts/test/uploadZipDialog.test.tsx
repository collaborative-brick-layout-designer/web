// The zip dialog while it sends: Esc stops the upload and says what was
// added, instead of closing over parts still being sent; and a zip with
// nothing to send leads back to choosing another.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UploadPartsZipDialog } from '../UploadPartsZipDialog';

const sent: (() => void)[] = [];
let items: { key: string; kind: 'part'; displayName: string; xml: Uint8Array; sprite: Uint8Array; mime: 'image/gif' }[] = [];
vi.mock('../partsZip', async (original) => ({ ...(await original<typeof import('../partsZip')>()), scanPartsZip: async () => ({ items, skipped: [{ name: 'x.xml', reason: 'No picture.' }], ignored: 0 }) }));
vi.mock('../../api', () => ({
  api: {
    me: () => Promise.resolve({ user: { id: 'me' } }),
    parts: { catalog: () => Promise.resolve({ parts: [] }) },
    customParts: { list: () => Promise.resolve({ parts: [] }), create: () => new Promise<void>((ok) => sent.push(ok)), replace: () => Promise.resolve() },
  },
}));

afterEach(() => {
  cleanup();
  sent.length = 0;
});

async function open(onClose: () => void) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UploadPartsZipDialog onClose={onClose} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByTestId('parts-zip-input'), { target: { files: [new File(['z'], 'parts.zip')] } });
  await screen.findByTestId('parts-zip-ready');
}
const part = (key: string) => ({ key, kind: 'part' as const, displayName: key, xml: new Uint8Array(1), sprite: new Uint8Array(1), mime: 'image/gif' as const });

describe('the zip of parts dialog', () => {
  it('Esc while parts are sent stops and reports; Esc again closes', async () => {
    items = [part('a'), part('b'), part('c')];
    const onClose = vi.fn();
    await open(onClose);
    await vi.waitFor(() => expect(screen.getByTestId('parts-zip-upload')).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByTestId('parts-zip-upload'));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => sent[0]!());
    expect((await screen.findByTestId('parts-zip-report')).textContent).toContain('1 added, 0 updated, 3 skipped.');
    expect(sent).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a zip with nothing to send: choose another without starting over', async () => {
    items = [];
    await open(() => undefined);
    expect(screen.getByTestId('parts-zip-upload')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Choose another zip' }));
    expect(screen.getByTestId('parts-zip-pick')).toBeTruthy();
  });
});
