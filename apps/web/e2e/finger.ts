// A finger on the screen, through Chromium: real touch events, so the
// page's own touch and pointer handling runs as on a phone or a tablet.

import type { CDPSession, Page } from '@playwright/test';

export interface Pt {
  x: number;
  y: number;
}

export class Finger {
  private constructor(private cdp: CDPSession) {}

  static async on(page: Page): Promise<Finger> {
    return new Finger(await page.context().newCDPSession(page));
  }

  private send(type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) {
    return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id })) });
  }

  async tap(p: Pt): Promise<void> {
    await this.send('touchStart', [p]);
    await this.send('touchEnd', []);
  }

  /** Down at `from`, along to each of `to`, and up. `held` runs with the finger still down. */
  async drag(from: Pt, to: Pt | Pt[], held?: () => Promise<void>): Promise<void> {
    await this.send('touchStart', [from]);
    let at = from;
    for (const next of Array.isArray(to) ? to : [to]) {
      for (let i = 1; i <= 8; i++) await this.send('touchMove', [{ x: at.x + ((next.x - at.x) * i) / 8, y: at.y + ((next.y - at.y) * i) / 8 }]);
      at = next;
    }
    await held?.();
    await this.send('touchEnd', []);
  }
}

/** The device a spec runs on, by touch: a phone or a tablet, `width` by `height`. */
export const touchDevice = (width: number, height: number) => ({ viewport: { width, height }, screen: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

/** SHOTS=<dir> saves a light and a dark picture along the way. */
export async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.SHOTS) return;
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS}/${name}-${colorScheme}.png` });
  }
}
