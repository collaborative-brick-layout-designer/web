// @vitest-environment jsdom
// Sharing to the catalog: what's wrong with the tags is said in words (the
// server only answers "invalid_input"), and the badge says an update was
// declined, and why, while the version before it stays public.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api, type MyCatalogItem } from '../../api';
import { CatalogBadge, readTags, ShareToCatalogDialog } from '../ShareToCatalog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const item = (over: Partial<MyCatalogItem>): MyCatalogItem => ({ id: 'i', kind: 'module', sourceId: 'm', title: 'Yard', status: 'public', reason: null, version: 1, pendingVersion: null, ...over });

describe('the badge', () => {
  it('says an update was declined, and why', () => {
    render(<CatalogBadge item={item({ declinedUpdate: { version: 2, reason: 'The picture is blurry' } })} />);
    expect(screen.getByTestId('catalog-badge').textContent).toBe('Public · update declined: The picture is blurry');
  });
  it('is just Public without one', () => {
    render(<CatalogBadge item={item({ declinedUpdate: null })} />);
    expect(screen.getByTestId('catalog-badge').textContent).toBe('Public');
  });
});

describe('tags', () => {
  it('are read as the server keeps them', () => {
    expect(readTags(' Station, 9V ,, station')).toEqual({ tags: ['station', '9v'] });
    expect(readTags('')).toEqual({ tags: [] });
  });

  it('too many, or one too long, is said in the dialog, and nothing is sent', () => {
    const share = vi.spyOn(api.catalog, 'share').mockResolvedValue({ id: 'i', version: 1, status: 'in_review' } as never);
    vi.spyOn(api.catalog, 'settings').mockResolvedValue({ modules: true, review: 'moderators' } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ShareToCatalogDialog kind="module" sourceId="m" title="Yard" onClose={() => undefined} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    const tags = screen.getByLabelText(/^Tags/);
    fireEvent.change(tags, { target: { value: 'a,b,c,d,e,f,g,h,i' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(screen.getByText('That’s 9 tags. Use 8 at most.')).toBeTruthy();
    fireEvent.change(tags, { target: { value: 'a very very long tag indeed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(screen.getByText(/is too long for a tag/)).toBeTruthy();
    expect(share).not.toHaveBeenCalled();
  });
});
