// CIE Lab colors, as the desktop's src/import/look/LabColor.cpp: a step in
// lightness that looks the same in every color.

export type Lab = [number, number, number];

const linear = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
/** sRGB's 256 values as light, worked out once. */
const LINEAR = Float64Array.from({ length: 256 }, (_, c) => linear(c));

/** From sRGB, whole numbers from 0 to 255. */
export function toLab(r: number, g: number, b: number): Lab {
  const lr = LINEAR[r]!;
  const lg = LINEAR[g]!;
  const lb = LINEAR[b]!;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const y = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const z = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** To sRGB, whole numbers from 0 to 255. */
export function fromLab(lab: Lab): [number, number, number] {
  const fy = (lab[0] + 16) / 116;
  const fx = fy + lab[1] / 500;
  const fz = fy - lab[2] / 200;
  const back = (t: number) => (t > 6 / 29 ? t * t * t : ((116 * t - 16) * 27) / 24389);
  const x = back(fx) * 0.95047;
  const y = back(fy);
  const z = back(fz) * 1.08883;
  const channel = (c: number) => {
    c = Math.max(0, Math.min(1, c));
    c = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(c * 255);
  };
  return [
    channel(3.2404542 * x - 1.5371385 * y - 0.4985314 * z),
    channel(-0.969266 * x + 1.8760108 * y + 0.041556 * z),
    channel(0.0556434 * x - 0.2040259 * y + 1.0572252 * z),
  ];
}
