import { describe, expect, test } from "vitest";
import { CalculateCost } from "../../src/lib/cost_calculator";

/**
 * 視界スコア (道のカーブ) を、継ぎ目の前後 15m の点の向きを比べて求めていることを確かめる
 */

const EARTH_RADIUS_M = 6371008.8;
const LAT0 = 37.44;
const COS_LAT0 = Math.cos((LAT0 * Math.PI) / 180);
/** 平面座標 [m] → 緯度経度 */
const at = (x: number, y: number) => ({
  lat: LAT0 + ((y / EARTH_RADIUS_M) * 180) / Math.PI,
  lng: 138.85 + ((x / EARTH_RADIUS_M) * 180) / Math.PI / COS_LAT0,
});

/** 点列 [m] から FoldedEdge を作る */
function foldedEdge(points: [number, number][], highway: string): App.FoldedEdge {
  const coords = points.map(([x, y]) => at(x, y));
  return {
    type: "FoldedEdge", id: "e", begin: "a", end: "b", direction: "both",
    segments: coords.slice(1).map((end, i) => ({
      begin_coordinate: coords[i], end_coordinate: end, highway,
      width: null, sidewalk: null, maxspeed: null, lanes: null, tags: {},
    })),
  } as App.FoldedEdge;
}

/** 長さ lengths の区間を、継ぎ目ごとに bendsDeg [度] ずつ曲げながらつないだ点列 */
function polyline(lengths: number[], bendsDeg: number[]): [number, number][] {
  const points: [number, number][] = [[0, 0]];
  let dir = 0;
  lengths.forEach((len, i) => {
    if (i > 0) dir += (bendsDeg[i - 1] * Math.PI) / 180;
    const [x, y] = points[points.length - 1];
    points.push([x + len * Math.cos(dir), y + len * Math.sin(dir)]);
  });
  return points;
}

/** step [m] おきの頂点が、交互に ±deg [度] ずつ折れ曲がる (全体としてはまっすぐな) 道 */
const zigzag = (count: number, step: number, deg: number) =>
  polyline(Array(count).fill(step), Array(count - 1).fill(0).map((_, i) => (i % 2 ? deg : -deg)));

/** 直線 100m → 半径 radius [m] で angleDeg [度] 曲がる円弧 (頂点 step [m] おき) → 直線 100m */
function curve(radius: number, angleDeg: number, step: number): [number, number][] {
  const arcLength = (radius * angleDeg * Math.PI) / 180;
  const n = Math.max(1, Math.round(arcLength / step));
  const d = arcLength / n;
  const deg = ((d / radius) * 180) / Math.PI;
  return polyline([100, ...Array(n).fill(d), 100], [deg / 2, ...Array(n - 1).fill(deg), deg / 2]);
}

const viewScore = (points: [number, number][], highway: string) => {
  const edge = CalculateCost(foldedEdge(points, highway));
  if (edge instanceof Error) throw edge;
  return edge.view_score;
};

describe("視界スコア (道のカーブ)", () => {
  test("まっすぐな道は 1", () => {
    expect(viewScore(polyline([50, 50, 50, 50], [0, 0, 0]), "primary")).toBeCloseTo(1, 6);
  });

  test("頂点が細かく、わずかにぶれているだけの幹線道路を 0 にしない", () => {
    // 旧方式 (頂点ごとの角度 ÷ 区間の長さ) では、5m おき ±1° のぶれの trunk が 0 になっていた
    expect(viewScore(zigzag(40, 5, 1), "trunk")).toBeGreaterThan(0.7);
    expect(viewScore(zigzag(40, 5, 1), "primary")).toBeGreaterThan(0.8);
  });

  test("同じカーブなら、頂点の間隔によらずほぼ同じ値になる", () => {
    for (const [radius, angle, highway] of [[15, 90, "residential"], [100, 45, "secondary"], [500, 20, "primary"]] as const) {
      const dense = viewScore(curve(radius, angle, 2), highway);
      const sparse = viewScore(curve(radius, angle, 10), highway);
      expect(Math.abs(dense - sparse)).toBeLessThan(0.05);
    }
  });

  test("基準の半径以上のカーブは満点", () => {
    // trunk (一般国道) の基準は 120m
    expect(viewScore(curve(150, 30, 5), "trunk")).toBeCloseTo(1, 6);
    expect(viewScore(curve(500, 20, 5), "trunk")).toBeCloseTo(1, 6);
  });

  test("基準よりきついカーブほど低い", () => {
    const loose = viewScore(curve(150, 45, 5), "trunk");
    const tight = viewScore(curve(60, 45, 5), "trunk");
    const sharp = viewScore(curve(20, 45, 5), "trunk");
    expect(tight).toBeLessThan(loose);
    expect(sharp).toBeLessThan(tight);
  });

  test("ゆるく曲がる国道を 0 にしない", () => {
    // 131m の一般国道が、交差点の手前で 18° ほどゆるく曲がる
    const points = polyline([40, 40, 20, 6, 6, 6, 6, 7], [0, 0, 3, 4, 4, 4, 3]);
    expect(viewScore(points, "trunk")).toBeGreaterThan(0.7);
  });

  test("セグメントの向きがそろっていなくても計算できる", () => {
    const edge = foldedEdge(polyline([50, 50, 50], [0, 0]), "primary");
    const [s0] = edge.segments;
    edge.segments[0] = { ...s0, begin_coordinate: s0.end_coordinate, end_coordinate: s0.begin_coordinate };
    const result = CalculateCost(edge);
    if (result instanceof Error) throw result;
    expect(result.view_score).toBeCloseTo(1, 6);
  });
});
