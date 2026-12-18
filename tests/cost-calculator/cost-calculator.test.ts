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

/** 幅だけを変えた FoldedEdge を作る */
function foldedWithWidths(widths: (number | null)[]): App.FoldedEdge {
  const edge = foldedEdge(
    polyline(Array(widths.length).fill(50), Array(Math.max(0, widths.length - 1)).fill(0)),
    "residential",
  );
  edge.segments.forEach((segment, i) => { segment.width = widths[i]; });
  return edge;
}

describe("視界スコア (道のカーブ)", () => {
  test("まっすぐな道は 1", () => {
    expect(viewScore(polyline([50, 50, 50, 50], [0, 0, 0]), "primary")).toBeCloseTo(1, 6);
  });
  test("既知の幅員の最小値を記録する", () => {
    const cost = CalculateCost(foldedWithWidths([8, 2, null]));
    if (cost instanceof Error) throw cost;
    expect(cost.min_known_width).toBe(2);

    const unknown = CalculateCost(foldedWithWidths([null, null]));
    if (unknown instanceof Error) throw unknown;
    expect(unknown.min_known_width).toBeNull();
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

  test("基準の最小曲線半径よりきついカーブは、ゆるいカーブより低い", () => {
    // secondary の基準は 80m (それ以上の半径は満点 1 になる)
    const tight = viewScore(curve(50, 45, 5), "secondary");
    const gentle = viewScore(curve(500, 45, 5), "secondary");
    expect(gentle).toBeCloseTo(1, 6);
    expect(tight).toBeLessThan(gentle);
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
