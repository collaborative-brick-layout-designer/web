// Pop-ups in this browser (Web Push): whether it can, whether it's on here,
// and turning it on or off. The service worker (/sw.js) is registered only
// when someone turns pop-ups on.

import { api } from '../api';

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** 'granted' | 'denied' | 'default', or 'unsupported'. */
export function permission(): NotificationPermission | 'unsupported' {
  return pushSupported() ? Notification.permission : 'unsupported';
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

/** This browser's subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg ? await reg.pushManager.getSubscription() : null;
}

function keyBytes(b64url: string): Uint8Array {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(sub: PushSubscription, key: Uint8Array): boolean {
  const had = sub.options?.applicationServerKey;
  if (!had) return true; // the browser doesn't say
  const a = new Uint8Array(had);
  return a.length === key.length && a.every((b, i) => b === key[i]);
}

/** Sign this browser up with the site's key and tell the server (the browser has said yes already). */
async function signUp(reg: ServiceWorkerRegistration, publicKey: string): Promise<string> {
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // The site has a new key: a sign-up with the old one gets nothing any more.
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  const saved = await api.push.subscribe({ endpoint: json.endpoint ?? sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } });
  remember({ id: saved.id, account: saved.account ?? null, signIn: saved.signIn ?? null });
  return saved.id;
}

/** Ask the browser, sign it up and tell the server. Returns the server's id for it. */
export async function enablePush(): Promise<string> {
  if (!pushSupported()) throw new Error('This browser can’t show pop-up notifications.');
  const key = await api.push.key();
  if (!key.enabled || !key.publicKey) throw new Error('Pop-up notifications are turned off on this site.');
  const asked = await Notification.requestPermission();
  if (asked !== 'granted') throw new Error(asked === 'denied' ? 'Your browser is blocking notifications from this site. Allow them in the browser’s site settings, then try again.' : 'Notifications weren’t allowed.');
  const reg = (await registration()) ?? (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  await navigator.serviceWorker.ready;
  return signUp(reg, key.publicKey);
}

const ID_KEY = 'cbld-push-id';
const FOR_KEY = 'cbld-push-for';

/** What this browser remembers of its sign-up: the server's id for it, for whom, and in which sign-in. */
interface Remembered {
  id: string;
  account: string | null;
  signIn: string | null;
}

function remember(r: Remembered): void {
  try {
    localStorage.setItem(ID_KEY, r.id);
    localStorage.setItem(FOR_KEY, JSON.stringify([r.account, r.signIn]));
  } catch {
    // Private window: "Turn off here" still unsubscribes the browser.
  }
}

function remembered(): Remembered | null {
  try {
    const id = localStorage.getItem(ID_KEY);
    if (!id) return null;
    const [account, signIn] = JSON.parse(localStorage.getItem(FOR_KEY) ?? '[]') as (string | null)[];
    return { id, account: account ?? null, signIn: signIn ?? null };
  } catch {
    return null;
  }
}

/**
 * Pop-ups belong to a browser's sign-in, and stop with it. Once the same
 * person is signed in here again, a browser where they had them on gets
 * them back, without being asked. (Removed in Settings meanwhile: they
 * stay off.) Called when a page opens signed in.
 */
export async function keepPush(): Promise<void> {
  const had = remembered();
  if (!had || permission() !== 'granted') return;
  const reg = await registration();
  if (!reg || !(await reg.pushManager.getSubscription())) return;
  const now = await api.push.list();
  if (!now.signIn || !now.account) return; // an older server
  const listed = now.subscriptions.some((d) => d.id === had.id);
  if (had.account ? had.account !== now.account : !listed) return;
  if (had.signIn === now.signIn) {
    if (!listed) await disablePush(null);
    return;
  }
  const key = await api.push.key();
  if (key.enabled && key.publicKey) await signUp(reg, key.publicKey);
}

/** Sign out, telling the server which pop-up address this browser has, so its pop-ups stop with it. */
export async function signOut(): Promise<{ ok: true }> {
  const endpoint = await Promise.race([
    currentSubscription().then(
      (s) => s?.endpoint,
      () => undefined,
    ),
    new Promise<undefined>((done) => setTimeout(() => done(undefined), 1000)),
  ]);
  return api.logout(endpoint);
}

/** The server's id for this browser's subscription, when this browser remembers it. */
export function thisBrowserId(): string | null {
  try {
    return localStorage.getItem(ID_KEY);
  } catch {
    return null;
  }
}

/** Stop pop-ups in this browser (the server forgets it too, when `id` is given). */
export async function disablePush(id: string | null = thisBrowserId()): Promise<void> {
  const sub = await currentSubscription();
  if (sub) await sub.unsubscribe().catch(() => undefined);
  if (id) await api.push.remove(id).catch(() => undefined);
  try {
    localStorage.removeItem(ID_KEY);
    localStorage.removeItem(FOR_KEY);
  } catch {
    // Nothing kept.
  }
}
