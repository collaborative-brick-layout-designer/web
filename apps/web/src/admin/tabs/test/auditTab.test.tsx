// Admin › Audit log says in words when the live editor refused (or let
// through but flagged) an update that would mix another layout in.

import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../api', () => ({
  api: {
    admin: {
      auditLog: async () => ({
        total: 3,
        limit: 50,
        offset: 0,
        events: [
          {
            id: 1,
            layoutId: 'layout-b',
            resourceKind: null,
            resourceId: null,
            userId: 'u1',
            userName: 'Aaron',
            eventType: 'layout_merge_refused',
            payload: { foreignLayers: 7, unseenClients: 3, client: 'BrickLayoutDesigner/1.2.0 (desktop)' },
            createdAt: Date.now(),
          },
          {
            id: 2,
            layoutId: 'layout-c',
            resourceKind: null,
            resourceId: null,
            userId: 'u1',
            userName: 'Aaron',
            eventType: 'layout_merge_suspected',
            payload: { foreignLayers: 0, unseenClients: 5 },
            createdAt: Date.now(),
          },
          {
            id: 3,
            layoutId: 'layout-d',
            resourceKind: null,
            resourceId: null,
            userId: 'u1',
            userName: 'Aaron',
            eventType: 'layout_update_refused',
            payload: { kind: 'unreadable', why: 'a string has a NUL character in it', client: 'Mozilla/5.0' },
            createdAt: Date.now(),
          },
          {
            id: 4,
            layoutId: 'layout-e',
            resourceKind: null,
            resourceId: null,
            userId: null,
            userName: null,
            eventType: 'shared_module_repair',
            payload: { placedId: 'p', removed: 2, restored: 0 },
            createdAt: Date.now(),
          },
        ],
      }),
    },
  },
}));

const { AuditTab } = await import('../AuditTab');

describe('AuditTab', () => {
  it('describes merge refusals and flags in plain words', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuditTab />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        'Refused a live update that would have mixed another layout into this one: it brought 7 layers from elsewhere (from BrickLayoutDesigner/1.2.0 (desktop)). Nothing was changed, and that connection was closed.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Tidied up a shared module: 2 extra copies of parts were taken out/)).toBeTruthy();
    expect(screen.getByText(/came from 5 editors this layout had never seen at once/)).toBeTruthy();
    expect(
      screen.getByText(
        "Refused a live update the apps can't read (a string has a NUL character in it) (from Mozilla/5.0). Nothing was changed, and that connection was closed.",
      ),
    ).toBeTruthy();
  });
});

describe('Admin › Audit log: erased from Recently deleted', () => {
  it('says what was erased early, in words', async () => {
    const { auditSentence } = await import('../AuditTab');
    expect(
      auditSentence({ id: 9, layoutId: null, resourceKind: 'module', resourceId: 'm1', userId: 'u1', userName: 'Ada', eventType: 'delete_forever', payload: { title: 'Station' }, createdAt: 1 } as never),
    ).toBe('Erased the module “Station” from Recently deleted, before its 30 days were up.');
  });
});

describe('Admin › Audit log: a site admin looked at a layout', () => {
  it('says whose layout, and that the owner wasn’t told', async () => {
    const { auditSentence } = await import('../AuditTab');
    const base = { id: 10, layoutId: null, resourceKind: 'layout', resourceId: 'l1', userId: 'a1', userName: 'Admin', eventType: 'admin_layout_view', createdAt: 1 };
    expect(auditSentence({ ...base, payload: { title: 'Town', ownerUserId: 'u1', ownerOrgId: null } } as never)).toBe('A site admin opened the layout “Town”, read only. The owner wasn’t told.');
    expect(auditSentence({ ...base, payload: { title: 'Town', ownerOrgId: 'o1', clubName: 'Brick Club' } } as never)).toContain('(the club Brick Club’s)');
    expect(auditSentence({ ...base, payload: { title: 'Town', ownerOrgId: null, trashed: true } } as never)).toBe(
      'A site admin looked at the deleted layout “Town” in Recently deleted, read only. The owner wasn’t told.',
    );
  });
});
