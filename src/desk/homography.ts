export type Point = readonly [x: number, y: number];

/**
 * The CSS matrix3d that maps a width x height box at the origin onto four screen points, given
 * clockwise from the top left. Used to lay the live ledger over the page of the 3D book.
 */
export function boxToQuad(width: number, height: number, [p0, p1, p2, p3]: [Point, Point, Point, Point]): string {
  const dx1 = p1[0] - p2[0];
  const dy1 = p1[1] - p2[1];
  const dx2 = p3[0] - p2[0];
  const dy2 = p3[1] - p2[1];
  const dx3 = p0[0] - p1[0] + p2[0] - p3[0];
  const dy3 = p0[1] - p1[1] + p2[1] - p3[1];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  const m = [
    (p1[0] - p0[0] + g * p1[0]) / width, (p1[1] - p0[1] + g * p1[1]) / width, 0, g / width,
    (p3[0] - p0[0] + h * p3[0]) / height, (p3[1] - p0[1] + h * p3[1]) / height, 0, h / height,
    0, 0, 1, 0,
    p0[0], p0[1], 0, 1,
  ];
  return `matrix3d(${m.map((n) => n.toFixed(10)).join(",")})`;
}
