import { describe, expect, test } from "vitest";
import { applyIntersectionVisibility, computeIntersectionVisibility, ObstacleIndex } from "../../src/lib/intersection_view";
import { coordinateToMesh, type PlateauObstacleMap } from "../../src/lib/plateau";
import { CrossConvert } from "../../src/lib/cross_transform";

// 長岡付近の十字路。交差点の中心を原点とした平面座標 [m] で地図を作る
const LAT0 = 37.4474, LNG0 = 138.8513;
const M_PER_DEG_LAT = 111195;
const at = (x: number, y: number): App.Coordinate => ({
  lat: LAT0 + y / M_PER_DEG_LAT,
  lng: LNG0 + x / (M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180)),
});
/** 平面座標 [m] の長方形 → 外周 [lng, lat, ...] */
const rect = (x0: number, y0: number, x1: number, y1: number): number[] =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap(([x, y]) => { const c = at(x, y); return [c.lng, c.lat]; });

/** 中心 x と、東西南北に 50m 延びる 4 本の道 */
const crossroad = (): App.OSMGraph => {
  const legs: Record<string, [number, number]> = { n: [0, 50], s: [0, -50], e: [50, 0], w: [-50, 0] };
  const graph: App.OSMGraph = {
    nodes: { x: { type: "MapNode", id: "x", coordinate: at(0, 0), edges: [] } },
    edges: {},
  };
  for (const [id, [x, y]] of Object.entries(legs)) {
    graph.nodes[id] = { type: "MapNode", id, coordinate: at(x, y), edges: [`e${id}`] };
    graph.nodes.x.edges.push(`e${id}`);
    graph.edges[`e${id}`] = { type: "OSMEdge", id: `e${id}`, begin: "x", end: id, highway: "residential", width: null, sidewalk: null, direction: "both", maxspeed: null, lanes: null, tags: {} };
  }
  return graph;
};

const obstacleMap = (rings: number[][], covered = true): PlateauObstacleMap => ({
  heightM: 1.2,
  obstacles: rings.map((ring) => ({ ring, height: 10 })),
  coveredMeshes: new Set(covered ? [coordinateToMesh(LAT0, LNG0)] : []),
});

// 道幅 6m の十字路の南東の角を建物が埋めている
const southEastBuilding = rect(3, -40, 40, -3);

describe("ObstacleIndex.blocks", () => {
  const index = new ObstacleIndex(obstacleMap([southEastBuilding]));
  test("建物を横切る視線はさえぎられる", () => {
    expect(index.blocks(index.toXY(at(0, -5)), index.toXY(at(10, 0)))).toBe(true);
  });
  test("建物の無い側の視線は通る", () => {
    expect(index.blocks(index.toXY(at(0, -5)), index.toXY(at(-10, 0)))).toBe(false);
    expect(index.blocks(index.toXY(at(0, 5)), index.toXY(at(10, 0)))).toBe(false);
  });
  test("ignoreInside の点を含む建物は無視する", () => {
    const inside = index.toXY(at(10, -10));
    expect(index.blocks(inside, index.toXY(at(-10, 0)), [inside])).toBe(false);
  });
});

describe("computeIntersectionVisibility", () => {
  test("角の建物に面した進入方向だけ見通しが悪い (正面の道は判定に使わない)", () => {
    const visibility = computeIntersectionVisibility(crossroad(), new ObstacleIndex(obstacleMap([southEastBuilding])));
    // 南から進入: 右 (東) の 3 本の視線がさえぎられ、左 (西) の 3 本は通る
    expect(visibility.get("x_s")).toBeCloseTo(0.5);
    // 東から進入: 左 (南) がさえぎられる
    expect(visibility.get("x_e")).toBeCloseTo(0.5);
    expect(visibility.get("x_n")).toBe(1);
    expect(visibility.get("x_w")).toBe(1);
  });

  test("建物が無ければすべて 1", () => {
    const visibility = computeIntersectionVisibility(crossroad(), new ObstacleIndex(obstacleMap([])));
    expect([...visibility.values()]).toEqual([1, 1, 1, 1]);
  });

  test("建物の有無が分からない (整備範囲外の) 交差点は含めない", () => {
    expect(computeIntersectionVisibility(crossroad(), new ObstacleIndex(obstacleMap([southEastBuilding], false))).size).toBe(0);
  });
});

describe("applyIntersectionVisibility", () => {
  const convert = () => {
    const cc = CrossConvert(crossroad());
    if (cc instanceof Error) throw cc;
    return cc;
  };
  /** 交差点の中の辺 (a の方向から入り、b の方向へ出る) の視界スコア */
  const viewScore = (graph: App.CrossConvertedGraph, a: string, b: string) => {
    const edge = Object.values(graph.edges).find((e) => e.type === "MapVCrossEdge" && e.begin === `x_${a}` && e.end === `x_${b}`);
    return edge?.type === "MapVCrossEdge" ? edge.view_score : NaN;
  };

  test("交差点の中の辺の視界スコアに、進入方向の見通しを掛ける", () => {
    const graph = convert();
    const visibility = computeIntersectionVisibility(crossroad(), new ObstacleIndex(obstacleMap([southEastBuilding])));
    // 十字路の向き付きの辺は 4 × 3 = 12 本。どれも進入方向の見通しが分かる
    expect(applyIntersectionVisibility(graph, visibility)).toBe(12);
    // 南から入る辺は、どこへ出ても 0.5 倍 (右折・直進・左折)
    expect(viewScore(graph, "s", "e")).toBeCloseTo(0.5);
    expect(viewScore(graph, "s", "n")).toBeCloseTo(0.5);
    expect(viewScore(graph, "s", "w")).toBeCloseTo(0.5);
    // 同じ 2 本の道でも、北から南へ抜ける向きは北の見通し (1) を使う
    expect(viewScore(graph, "n", "s")).toBeCloseTo(1);
    // 東から入る辺は 0.5 倍、西から入る辺はそのまま
    expect(viewScore(graph, "e", "w")).toBeCloseTo(0.5);
    expect(viewScore(graph, "w", "n")).toBeCloseTo(1);
  });

  test("見通しが分からない辺はそのまま", () => {
    const graph = convert();
    expect(applyIntersectionVisibility(graph, new Map())).toBe(0);
    expect(viewScore(graph, "s", "e")).toBe(1);
  });
});
