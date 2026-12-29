const turn = Math.PI * 2;

function point(values: number[]): string {
  return values.map(value => Math.round(value * 100) / 100).join(' ');
}

// Closed Catmull–Rom curves converted to cubic SVG segments once per module.
export const contours = Array.from({ length: 43 }, (_, layer) => {
  const t = layer / 42;
  const points = Array.from({ length: 80 }, (_, i) => {
    const a = i * turn / 80;
    const r = 121 + 62 * t + 11 * Math.cos(2 * a + 1.22 + 3.35 * t)
      + 10 * Math.sin(3 * a + 1.6 - 4.9 * t) + 4 * Math.cos(5 * a - .6 + 3.5 * t);
    return [Math.sin(a) * r + 9 * Math.sin(6.1 * t + .6), -Math.cos(a) * r - 10 * Math.sin(6 * t)];
  });
  const at = (i: number) => points[(i + points.length) % points.length];
  let path = 'M' + point(at(0));
  points.forEach((b, i) => {
    const a = at(i - 1), c = at(i + 1), d = at(i + 2);
    const first = b.map((v, k) => v + (c[k] - a[k]) / 6);
    const last = c.map((v, k) => v - (d[k] - b[k]) / 6);
    path += 'C' + point(first) + ' ' + point(last) + ' ' + point(c);
  });
  return { path: path + 'Z', opacity: .68 + .19 * Math.cos(t * turn) };
});

export function dayAt(x: number, y: number, span: number): number {
  return Math.round((Math.atan2(x, -y) / turn + 1) * span) % span + 1;
}
