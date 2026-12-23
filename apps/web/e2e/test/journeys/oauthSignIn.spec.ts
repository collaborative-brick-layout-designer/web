// Journey: signing in with GitHub and with Google.
//
// Nina has never been here: "Continue with GitHub" from a club invite's
// sign-in page signs her up and brings her back where she was going, and
// her Profile shows GitHub linked. Ola does the same with Google, and Mira
// with her workplace's single sign-on (any OpenID Connect provider). Ada
// already has an account with a password: her GitHub account has the
// same email, so signing in with it doesn't take her account over; it
// asks, and once she's signed in to her account she links GitHub from
// Profile. Lena links the GitHub account she has at another address from her
// Profile, and Omar is told when his is somebody else's already. A Google account whose address Google hasn't confirmed is
// turned away with a reason, and so is a sign-in the person cancels (said as canceled).
//
// The providers are the e2e stand-in (e2e/oauthMock.ts): the server runs
// with OAUTH_MOCK_ORIGIN and test client ids (.github/workflows/journeys.yml).

import { test, expect, type Page } from '@playwright/test';
import { ensureUser, signIn } from '../../helpers';
import { OAuthMock } from '../../oauthMock';

const ts = Date.now();
const mock = new OAuthMock();

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

test.beforeAll(async () => {
  await mock.start();
});
test.afterAll(async () => {
  await mock.stop();
});

async function me(page: Page) {
  const res = await page.request.get('/api/auth/me');
  return ((await res.json()) as { user: { email: string; displayName: string; linkedProviders: string[] } | null }).user;
}

test.beforeEach(async ({ page }) => {
  const providers = (await (await page.request.get('/api/auth/providers')).json()) as { providers: { id: string; enabled: boolean }[] };
  test.skip(
    !['github', 'google', 'oidc'].every((id) => providers.providers.find((p) => p.id === id)?.enabled),
    'GitHub, Google and single sign-on are off on this server (start it with the e2e OAuth env from journeys.yml)',
  );
});

test('a new person signs in with GitHub and lands where they were going', async ({ page }) => {
  const email = `j-oauth-nina-${ts}@example.com`;
  mock.next('github', { id: 100000 + (ts % 100000), login: `nina${ts}`, name: 'Nina Rails', email });
  await page.goto('/login?next=%2Fsettings');
  await page.getByRole('link', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  expect(await me(page)).toMatchObject({ email, displayName: 'Nina Rails', linkedProviders: ['github'] });

  await page.goto('/profile');
  const github = page.locator('#sign-in li', { hasText: 'GitHub' });
  await expect(github.getByText('linked')).toBeVisible();
});

test('a new person signs in with Google', async ({ page }) => {
  const email = `j-oauth-ola-${ts}@example.com`;
  mock.next('google', { sub: `g-${ts}`, email, name: 'Ola Track' });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await me(page)).toMatchObject({ email, displayName: 'Ola Track', linkedProviders: ['google'] });
});

test('a new person signs in with single sign-on, and Profile shows it linked', async ({ page }) => {
  const email = `j-oauth-mira-${ts}@example.com`;
  mock.next('oidc', { sub: `sso-${ts}`, email, name: 'Mira Switch' });
  await page.goto('/login?next=%2Fsettings');
  await page.getByRole('link', { name: 'Continue with Single sign-on' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  expect(await me(page)).toMatchObject({ email, displayName: 'Mira Switch', linkedProviders: ['oidc'] });

  await page.goto('/profile');
  await expect(page.locator('#sign-in li', { hasText: 'Single sign-on' }).getByText('linked')).toBeVisible();
});

test('a GitHub account with an existing account’s email links only once that account says yes', async ({ page }) => {
  const email = `j-oauth-ada-${ts}@example.com`;
  await ensureUser(email, 'Ada');
  mock.next('github', { id: 200000 + (ts % 100000), login: `ada${ts}`, name: 'Ada GitHub', email });

  // Not signed in: the GitHub sign-in doesn't open her account.
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(/\/link$/);
  await expect(page.getByRole('heading', { name: 'Link this account?' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in to that account' })).toBeVisible();
  expect(await me(page)).toBeNull();
  // She may not know that account's password: the page has a way forward.
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(/\/login\?forgot=1&next=%2Flink$/);
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();

  // Signed in to her account (her password, here a session), she says yes.
  await signIn(page, email, 'Ada');
  await page.goto('/link');
  await expect(page.getByRole('heading', { name: 'Link GitHub to your account?' })).toBeVisible();
  await page.getByRole('button', { name: 'Link GitHub' }).click();
  await expect(page).toHaveURL(/\/profile#sign-in$/);
  await expect(page.locator('#sign-in li', { hasText: 'GitHub' }).getByText('linked')).toBeVisible();
  expect((await me(page))?.linkedProviders).toContain('github');

  // From now on GitHub signs her straight in.
  await page.context().clearCookies();
  mock.next('github', { id: 200000 + (ts % 100000), login: `ada${ts}`, name: 'Ada GitHub', email });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await me(page))?.email).toBe(email);
});

test('Link on Profile adds a GitHub account with another email address to the account signed in', async ({ page, browser }) => {
  const email = `j-oauth-lena-${ts}@example.com`;
  const work = { id: 300000 + (ts % 100000), login: `lena${ts}`, name: 'Lena at Work', email: `j-oauth-lena-work-${ts}@example.com` };
  await signIn(page, email, 'Lena');
  const github = page.locator('#sign-in li', { hasText: 'GitHub' });

  // She changes her mind at GitHub first: Profile says nothing was linked.
  await page.goto('/profile');
  await github.getByRole('link', { name: 'Link GitHub' }).click();
  await expect(page.getByRole('alert')).toHaveText('You canceled, so nothing was linked.');
  expect(await me(page)).toMatchObject({ email, linkedProviders: [] });

  mock.next('github', work);
  await github.getByRole('link', { name: 'Link GitHub' }).click();
  await expect(page.getByRole('heading', { name: 'Link GitHub to your account?' })).toBeVisible();
  await expect(page.getByText(work.email)).toBeVisible();
  await page.getByRole('button', { name: 'Link GitHub' }).click();
  await expect(page).toHaveURL(/\/profile#sign-in$/);
  await expect(github.getByText('linked')).toBeVisible();
  expect(await me(page)).toMatchObject({ email, displayName: 'Lena', linkedProviders: ['github'] });

  // GitHub signs her in to the same account.
  await page.context().clearCookies();
  mock.next('github', work);
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await me(page))?.email).toBe(email);

  // Omar picks that same GitHub account by mistake.
  const omar = await browser.newContext();
  const o = await omar.newPage();
  await signIn(o, `j-oauth-omar-${ts}@example.com`, 'Omar');
  await o.goto('/profile');
  mock.next('github', work);
  await o.locator('#sign-in li', { hasText: 'GitHub' }).getByRole('link', { name: 'Link GitHub' }).click();
  await expect(o.getByRole('alert')).toContainText('already linked to another account here');
  expect(await me(o)).toMatchObject({ displayName: 'Omar', linkedProviders: [] });
  await omar.close();
});

test('an unconfirmed Google address, and a canceled sign-in, say why on the sign-in page', async ({ page }) => {
  mock.next('google', { sub: `g-unverified-${ts}`, email: `j-oauth-unv-${ts}@example.com`, email_verified: false });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(/\/login\?error=email_not_verified$/);
  await expect(page.getByRole('alert')).toContainText('isn’t confirmed with the provider');
  expect(await me(page)).toBeNull();

  // Nobody queued: the stand-in answers as a provider does when the person cancels.
  await page.getByRole('link', { name: 'Continue with GitHub' }).click();
  // Said as what it was, not "took too long or another tab".
  await expect(page).toHaveURL(/\/login\?error=canceled$/);
  await expect(page.getByRole('alert')).toHaveText('You canceled the sign-in, so nothing changed. Choose a way to sign in below when you’re ready.');
  expect(await me(page)).toBeNull();
});
