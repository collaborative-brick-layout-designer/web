// A sign-in or password-reset link goes to the server log only when no mail
// server is set up. When one is set up and a send fails, only the failure is
// logged, never the link.

import { Writable } from 'node:stream';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mailSetUp = true;
vi.mock('../../email/sendVerification.js', () => ({
  sendVerificationEmail: async () => {
    throw new Error('smtp down');
  },
}));
vi.mock('../../email/transporter.js', async (orig) => ({
  ...(await orig<typeof import('../../email/transporter.js')>()),
  emailConfigured: async () => mailSetUp,
}));

const { loginAs, resetDb, waitForMailAfterRequests } = await import('../../test/helpers.js');
const { passwordRoutes, resetPasswordResetThrottleForTests } = await import('../auth/password.js');
const { attachUser } = await import('../../auth/cookie.js');

describe('logging sign-in links', () => {
  const lines: string[] = [];
  let app: ReturnType<typeof Fastify>;
  beforeEach(async () => {
    resetDb();
    resetPasswordResetThrottleForTests();
    lines.length = 0;
    const stream = new Writable({ write: (chunk, _e, cb) => (lines.push(String(chunk)), cb()) });
    app = Fastify({ logger: { level: 'info', stream } });
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    await app.register(passwordRoutes);
    waitForMailAfterRequests(app);
  });
  afterEach(async () => {
    await app.close();
  });

  async function trigger(): Promise<void> {
    mailSetUp = true;
    const u = await loginAs(app, 'link@example.com');
    expect(u.id).toBeTruthy();
    lines.length = 0;
    const reg = await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'link@example.com' } });
    expect(reg.statusCode).toBeLessThan(500);
    await app.inject({ method: 'POST', url: '/api/auth/password/resend-verification', payload: { email: 'link@example.com' } });
    await new Promise((r) => setTimeout(r, 200));
  }

  it('keeps the link out of the log when mail is set up and a send fails', async () => {
    await trigger();
    const log = lines.join('');
    expect(log).toMatch(/could not be delivered/);
    expect(log).not.toMatch(/token|verifyUrl|resetUrl/i);
  });

  it('still logs the link when no mail server is set up', async () => {
    await trigger(); // sets mailSetUp = true; flip it and go again
    mailSetUp = false;
    lines.length = 0;
    resetPasswordResetThrottleForTests();
    await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'link@example.com' } });
    await new Promise((r) => setTimeout(r, 200));
    expect(lines.join('')).toMatch(/resetUrl/);

  });
});
