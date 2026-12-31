/** Turns a picture into the 32×32, eight-colour form that fits in an inscription. Pure, so it can be tested. */
import { COLOURS, SIZE, type Art } from "./format";

type Rgb = [number, number, number];
const ROUNDS = 12;

/** Perceptual-enough squared distance (weighted RGB): cheap, and better than plain RGB for skin and greens. */
const distance = (a: Rgb, b: Rgb) => {
  const mean = (a[0] + b[0]) / 2;
  const [r, g, bl] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  return (2 + mean / 256) * r * r + 4 * g * g + (2 + (255 - mean) / 256) * bl * bl;
};

const nearest = (c: Rgb, palette: Rgb[]) => palette.reduce((best, p, i) => (distance(c, p) < distance(c, palette[best]) ? i : best), 0);

/** Transparent pixels are blended onto black. */
export function reduceColours(rgba: Uint8ClampedArray | Uint8Array): Art {
  const colours: Rgb[] = Array.from({ length: SIZE * SIZE }, (_, i) => {
    const a = rgba[i * 4 + 3] / 255;
    return [rgba[i * 4] * a, rgba[i * 4 + 1] * a, rgba[i * 4 + 2] * a];
  });

  // Start from colours that are far apart, then settle each one on the middle of its pixels (k-means).
  const mean = colours.reduce<Rgb>((s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2]], [0, 0, 0]).map((v) => v / colours.length) as Rgb;
  let palette: Rgb[] = [colours[nearest(mean, colours)]];
  while (palette.length < COLOURS) {
    const gap = (c: Rgb) => Math.min(...palette.map((p) => distance(c, p)));
    palette.push(colours.reduce((far, c) => (gap(c) > gap(far) ? c : far)));
  }
  for (let round = 0; round < ROUNDS; round++) {
    const sums = palette.map(() => [0, 0, 0, 0]);
    for (const c of colours) {
      const s = sums[nearest(c, palette)];
      s[0] += c[0];
      s[1] += c[1];
      s[2] += c[2];
      s[3]++;
    }
    palette = sums.map((s, i) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : palette[i]));
  }

  const rounded = palette.map((c) => c.map(Math.round) as Rgb);
  return { palette: Uint8Array.from(rounded.flat()), pixels: Uint8Array.from(colours, (c) => nearest(c, rounded)) };
}

/** Back to RGBA, for drawing. */
export function toRgba({ palette, pixels }: Art): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach((p, i) => out.set([palette[p * 3], palette[p * 3 + 1], palette[p * 3 + 2], 255], i * 4));
  return out;
}
