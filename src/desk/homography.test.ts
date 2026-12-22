import { expect, it } from "vitest";
import { boxToQuad, type Point } from "./homography";

function apply(css: string, x: number, y: number): Point {
  const m = css.slice(9, -1).split(",").map(Number);
  const w = m[3] * x + m[7] * y + m[15];
  return [(m[0] * x + m[4] * y + m[12]) / w, (m[1] * x + m[5] * y + m[13]) / w];
}

it("puts each corner of the box on its screen point", () => {
  const quad: [Point, Point, Point, Point] = [[120, 80], [700, 95], [830, 520], [40, 480]];
  const css = boxToQuad(1280, 800, quad);
  const corners: Point[] = [[0, 0], [1280, 0], [1280, 800], [0, 800]];
  corners.forEach(([x, y], i) => {
    const [px, py] = apply(css, x, y);
    expect(px).toBeCloseTo(quad[i][0], 1);
    expect(py).toBeCloseTo(quad[i][1], 1);
  });
});

it("leaves the box alone when the quad is the box itself", () => {
  const [x, y] = apply(boxToQuad(1280, 800, [[0, 0], [1280, 0], [1280, 800], [0, 800]]), 333, 444);
  expect(x).toBeCloseTo(333, 2);
  expect(y).toBeCloseTo(444, 2);
});
