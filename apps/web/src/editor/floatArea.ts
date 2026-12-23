// Where a floating panel may be: the part of the window you can see. On a
// touch screen the on-screen keyboard covers the bottom of the window
// without changing its size, so the visual viewport says what is left.

import { useEffect, useState } from 'react';
import type { FloatPos } from './dockLayout';

export interface FloatArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The visible part of the window, in the pixels `position: fixed` uses. */
export function visibleArea(): FloatArea {
  const vv = window.visualViewport;
  // Zoomed in with two fingers, the visual viewport is only a part of the page: the whole window counts then.
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  return { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height };
}

/** `visibleArea`, kept up to date: the screen turned, the keyboard opened, the window resized. */
export function useVisibleArea(): FloatArea {
  const [area, setArea] = useState(visibleArea);
  useEffect(() => {
    const read = () =>
      setArea((was) => {
        const now = visibleArea();
        return was.left === now.left && was.top === now.top && was.width === now.width && was.height === now.height ? was : now;
      });
    read();
    const vv = window.visualViewport;
    window.addEventListener('resize', read);
    window.addEventListener('orientationchange', read);
    vv?.addEventListener('resize', read);
    vv?.addEventListener('scroll', read);
    return () => {
      window.removeEventListener('resize', read);
      window.removeEventListener('orientationchange', read);
      vv?.removeEventListener('resize', read);
      vv?.removeEventListener('scroll', read);
    };
  }, []);
  return area;
}

/** The panel moved (and, where it is bigger than the area, shrunk) so all of it is inside `area`. */
export function keepInside(pos: FloatPos, area: FloatArea): FloatPos {
  const width = Math.min(pos.width, area.width);
  const height = Math.min(pos.height, area.height);
  return {
    x: Math.max(area.left, Math.min(pos.x, area.left + area.width - width)),
    y: Math.max(area.top, Math.min(pos.y, area.top + area.height - height)),
    width,
    height,
  };
}
