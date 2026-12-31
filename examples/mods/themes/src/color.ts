/** Colour sums, after WCAG 2.2: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio. */

export type Rgba = [number, number, number, number];

/** `#rgb`, `#rrggbb` or `rgb(r g b / a%)`, the forms the themes are written and made in. */
export function parse(color: string): Rgba {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color.trim())?.[1];

  if (hex) {
    const long = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
    const n = Number.parseInt(long, 16);

    return [n >> 16, (n >> 8) & 255, n & 255, 1];
  }

  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(color.trim());
  if (!rgb) throw new Error(`Not a colour: "${color}". Write it as #rrggbb.`);
  const [, r, g, b, a] = rgb;

  return [Number(r), Number(g), Number(b), Number(a) / 100];
}

export const hex = ([r, g, b]: Rgba): string =>
  `#${[r, g, b].map(n => Math.round(n).toString(16).padStart(2, '0')).join('')}`;

/** `t` of the way from `a` to `b`. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [parse(a), parse(b)];

  return hex([0, 1, 2, 3].map(i => x[i]! + (y[i]! - x[i]!) * t) as Rgba);
}

export function alpha(color: string, opacity: number): string {
  const [r, g, b] = parse(color);

  return `rgb(${r} ${g} ${b} / ${Math.round(opacity * 100)}%)`;
}

/** What `top` looks like on the opaque `below`. */
export function over(top: string, below: string): string {
  return mix(below, hex(parse(top)), parse(top)[3]);
}

export function luminance(color: string): number {
  const [r, g, b] = parse(color).map(n => {
    const c = n / 255;

    return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgba;

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];

  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `color`, or when it's too faint on one of `grounds`, as little of the way to white or black as makes it read. */
export function readable(
  color: string,
  grounds: readonly string[],
  ratio: number,
): string {
  const worst = (c: string) => Math.min(...grounds.map(g => contrast(c, g)));
  if (worst(color) >= ratio) return color;
  const end = worst('#ffffff') > worst('#000000') ? '#ffffff' : '#000000';

  for (let t = 0.02; t < 1; t += 0.02) {
    const next = mix(color, end, t);
    if (worst(next) >= ratio) return next;
  }

  return end;
}
