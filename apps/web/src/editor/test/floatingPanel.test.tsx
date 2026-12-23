// Moving a floating panel by its title bar: a mouse, and a finger, which
// used to do nothing. On a touch screen all of the panel stays in sight,
// also once the screen is turned or the keyboard opens.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { FloatPos } from '../dockLayout';
import { keepInside } from '../floatArea';
import { FloatingPanel } from '../FloatingPanel';

vi.mock('../../help/HelpButton', () => ({ HelpButton: () => null }));

const at: FloatPos = { x: 100, y: 120, width: 280, height: 360 };

describe('keepInside', () => {
  const area = { left: 0, top: 0, width: 800, height: 600 };
  it('leaves a panel that is inside where it is', () => {
    expect(keepInside(at, area)).toEqual(at);
  });
  it('brings one back from any side', () => {
    expect(keepInside({ ...at, x: -50, y: -50 }, area)).toMatchObject({ x: 0, y: 0 });
    expect(keepInside({ ...at, x: 900, y: 900 }, area)).toMatchObject({ x: 520, y: 240, width: 280, height: 360 });
  });
  it('shrinks one that is bigger than the area, and follows an area that is moved', () => {
    expect(keepInside(at, { left: 0, top: 40, width: 200, height: 300 })).toEqual({ x: 0, y: 40, width: 200, height: 300 });
  });
});

describe('a floating panel', () => {
  const moved = vi.fn();
  function Host({ start = at }: { start?: FloatPos }) {
    const [pos, setPos] = useState(start);
    return (
      <FloatingPanel
        panelId="layers"
        title="Sheets"
        pos={pos}
        onMove={() => undefined}
        onPosChange={(_, p) => {
          moved(p);
          setPos((was) => ({ ...was, ...p }));
        }}
      >
        <input aria-label="inside" />
      </FloatingPanel>
    );
  }
  const spot = () => {
    const { left, top, width, height } = screen.getByRole('group', { name: 'Sheets' }).style;
    return [left, top, width, height].map((v) => parseFloat(v));
  };
  const grip = () => screen.getByTestId('float-grip');
  const pointer = (type: string, el: Element | Window, x: number, y: number, { button = 0, ...more }: { button?: number; pointerId?: number; pointerType?: string } = {}) =>
    act(() => void el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button }), { pointerId: 1, pointerType: 'touch', ...more })));
  const screenSize = (width: number, height: number) => {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    fireEvent(window, new Event('resize'));
  };
  let coarse = true;
  beforeEach(() => {
    coarse = true;
    moved.mockReset();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q.includes('coarse'), addEventListener: () => undefined, removeEventListener: () => undefined }));
    screenSize(800, 600);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    screenSize(1024, 768);
  });

  it('follows a finger, stays on the screen, and is kept once let go', () => {
    render(<Host />);
    pointer('pointerdown', grip(), 150, 130);
    pointer('pointermove', window, 250, 180);
    expect(spot().slice(0, 2)).toEqual([200, 170]);
    expect(moved).not.toHaveBeenCalled();
    // Another finger doesn't pull at it.
    pointer('pointermove', window, 10, 10, { pointerId: 2 });
    expect(spot().slice(0, 2)).toEqual([200, 170]);
    pointer('pointermove', window, 5000, -5000);
    pointer('pointerup', window, 5000, -5000);
    expect(moved.mock.calls).toEqual([[{ x: 520, y: 0 }]]);
    // Let go: the finger moves nothing any more.
    pointer('pointermove', window, 100, 100);
    expect(spot().slice(0, 2)).toEqual([520, 0]);
  });

  it('stays where the finger had it when the system takes the touch, and a tap moves nothing', () => {
    render(<Host />);
    pointer('pointerdown', grip(), 150, 130);
    pointer('pointermove', window, 160, 140);
    pointer('pointercancel', window, 0, 0);
    expect(moved.mock.calls).toEqual([[{ x: 110, y: 130 }]]);
    pointer('pointerdown', grip(), 150, 130);
    pointer('pointerup', window, 150, 130);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('isn’t dragged by its buttons, nor by a right click', () => {
    render(<Host />);
    pointer('pointerdown', screen.getByRole('button', { name: 'Hide Sheets' }), 150, 130);
    pointer('pointermove', window, 250, 180);
    pointer('pointerdown', grip(), 150, 130, { button: 2, pointerType: 'mouse' });
    pointer('pointermove', window, 250, 180);
    expect(spot()).toEqual([100, 120, 280, 360]);
  });

  it('comes back on the screen when that is turned, and goes back where it was after', () => {
    render(<Host start={{ ...at, y: 700 }} />);
    screenSize(600, 1200);
    expect(spot()).toEqual([100, 700, 280, 360]);
    screenSize(1200, 600);
    expect(spot()).toEqual([100, 240, 280, 360]);
    screenSize(1200, 300);
    expect(spot()).toEqual([100, 0, 280, 300]);
    screenSize(600, 1200);
    expect(spot()).toEqual([100, 700, 280, 360]);
    expect(moved).not.toHaveBeenCalled();
  });

  it('stays above the on-screen keyboard, unless the page is only zoomed', () => {
    const vv = Object.assign(new EventTarget(), { scale: 1, offsetLeft: 0, offsetTop: 0, width: 800, height: 600 });
    vi.stubGlobal('visualViewport', vv);
    render(<Host start={{ ...at, y: 220 }} />);
    act(() => {
      vv.height = 320;
      vv.dispatchEvent(new Event('resize'));
    });
    expect(spot()).toEqual([100, 0, 280, 320]);
    act(() => {
      Object.assign(vv, { scale: 2, width: 400, height: 300 });
      vv.dispatchEvent(new Event('resize'));
    });
    expect(spot()).toEqual([100, 220, 280, 360]);
  });

  it('with a mouse goes wherever it is dragged, as before', () => {
    coarse = false;
    render(<Host />);
    pointer('pointerdown', grip(), 150, 130, { pointerType: 'mouse' });
    pointer('pointermove', window, 1000, 130, { pointerType: 'mouse' });
    pointer('pointerup', window, 1000, 130, { pointerType: 'mouse' });
    expect(moved.mock.calls).toEqual([[{ x: 950, y: 120 }]]);
    expect(spot()).toEqual([950, 120, 280, 360]);
  });
});
