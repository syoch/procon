import { describe, expect, test } from "vitest";
import type z from "zod";
import { classifyTurn, secondsToCost } from "../../src/lib/turn";
import { CrossConvert } from "../../src/lib/cross_transform";
import { fold2DegreeEdges } from "../../src/lib/fold2degree";
import { calculateEdgeCost, pathFind } from "../../src/routes/api/path-find/path_finder";
import { MODE_PROFILES } from "../../src/lib/mode_profiles";
import { profileSchema } from "../../src/routes/api/path-find/query";
import type { SpeedProfile } from "../../src/routes/api/path-find/travel_speed";

// 交差点 x を原点とした平面座標 [m] で地図を作る (長岡付近)
const LAT0 = 37.4474, LNG0 = 138.8513;
const M_PER_DEG_LAT = 111195;
const at = (x: number, y: number): App.Coordinate => ({
  lat: LAT0 + y / M_PER_DEG_LAT,
  lng: LNG0 + x / (M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180)),
});

/** ノードの座標 [m] と、道 (つなぐノードの組と tags) から OSM グラフを作る */
function osmGraph(nodes: Record<string, [number, number]>, ways: [string, string, Record<string, string>?][]): App.OSMGraph {
  const graph: App.OSMGraph = { nodes: {}, edges: {} };
  for (const [id, [x, y]] of Object.entries(nodes)) {
    graph.nodes[id] = { type: "MapNode", id, coordinate: at(x, y), edges: [] };
  }
  for (const [a, b, tags] of ways) {
    const id = `${a}-${b}`;
    graph.edges[id] = {
      type: "OSMEdge", id, begin: a, end: b, highway: "residential", width: null, sidewalk: null,
      maxspeed: null, lanes: null, tags: { highway: "residential", ...tags }, direction: "both",
    };
    graph.nodes[a].edges.push(id);
    graph.nodes[b].edges.push(id);
  }
  return graph;
}

/** 十字路: 中心 x から東西南北に 50m */
const crossroad = () =>
  osmGraph({ x: [0, 0], n: [0, 50], s: [0, -50], e: [50, 0], w: [-50, 0] }, [["x", "n"], ["x", "s"], ["x", "e"], ["x", "w"]]);

type ModeProfile = (typeof MODE_PROFILES)[keyof typeof MODE_PROFILES];

/** 表示名と既定の重みを除いて方案として parse する */
function parsed(profile: ModeProfile, overrides: Partial<z.input<typeof profileSchema>> = {}) {
  const { name: _name, defaultParameters: _defaultParameters, ...rest } = profile;
  return profileSchema.parse({ ...rest, ...overrides });
}

const carProfile = parsed(MODE_PROFILES.car);
const walkProfile = parsed(MODE_PROFILES.walk);
const car: SpeedProfile = { kind: "motor", motorwayKmh: 100 };
const walk: SpeedProfile = { kind: "constant", kmh: 4.8 };
const params: App.SearchParameters = { lambda: 1, view_score_weight: 0.2, width_score_weight: 0.5, mix_score_weight: 0.3 };

describe("classifyTurn: 曲がり方の判定", () => {
  test("南から入って、東は右折・西は左折・北は直進 (左側通行)", () => {
    const g = crossroad();
    expect(classifyTurn(g, "x", "x-s", "x-e").turn).toBe("right");
    expect(classifyTurn(g, "x", "x-s", "x-w").turn).toBe("left");
    expect(classifyTurn(g, "x", "x-s", "x-n").turn).toBe("straight");
    // 角度は左が正、右が負
    expect(classifyTurn(g, "x", "x-s", "x-w").angle).toBeCloseTo(90, 0);
    expect(classifyTurn(g, "x", "x-s", "x-e").angle).toBeCloseTo(-90, 0);
  });

  test("向きは交差点のすぐ隣ではなく、道に沿って 20m 先の点で測る", () => {
    // 東の道は交差点を出てすぐ北東へ 45° 振れる (2m) が、その先はまっすぐ東へ続く
    const g = osmGraph(
      { x: [0, 0], s: [0, -50], n: [0, 50], k: [2, 2], e: [60, 2] },
      [["x", "s"], ["x", "n"], ["x", "k"], ["k", "e"]],
    );
    // 西から入ってくる道は無いので、南から入って東へ出る場合で確かめる (すぐ隣の点だと 45° の右折、20m 先だとほぼ 90° の右折)
    expect(classifyTurn(g, "x", "x-s", "x-k").angle).toBeLessThan(-80);
  });

  test("入る道と出る道が同じ名前なら、曲がっていても道なり", () => {
    // 国道が交差点で東へ向きを変え、北へは別の道が出ている
    const g = osmGraph(
      { x: [0, 0], s: [0, -50], e: [50, 0], n: [0, 50] },
      [["x", "s", { ref: "352" }], ["x", "e", { ref: "352" }], ["x", "n", { name: "別の道" }]],
    );
    expect(classifyTurn(g, "x", "x-s", "x-e").turn).toBe("follow");
    // 国道から外れて北へ進むのは直進 (角度で判定)
    expect(classifyTurn(g, "x", "x-s", "x-n").turn).toBe("straight");
    // 東から入って北へ出るのは、別の道への右折
    expect(classifyTurn(g, "x", "x-e", "x-n").turn).toBe("right");
  });
});

describe("CrossConvert: 交差点の中の辺は向き付き", () => {
  test("同じ 2 本の道でも、向きごとに別の辺になり、曲がり方が逆になる", () => {
    const cc = CrossConvert(crossroad());
    if (cc instanceof Error) throw cc;
    const cross = Object.values(cc.edges).filter((e): e is App.MapVCrossEdge => e.type === "MapVCrossEdge");
    expect(cross).toHaveLength(12);
    const se = cross.find((e) => e.begin === "x_s" && e.end === "x_e");
    const es = cross.find((e) => e.begin === "x_e" && e.end === "x_s");
    expect(se?.turn).toBe("right");
    expect(es?.turn).toBe("left");
    expect(se?.direction).toBe("forward");
    expect(se?.view_score).toBe(1);
  });
});

describe("交差点のコスト (避けたいものが「避けない」のとき)", () => {
  const edge = (turn: App.TurnKind, view = 1): App.MapVCrossEdge =>
    ({ type: "MapVCrossEdge", id: "c", begin: "a", end: "b", direction: "forward", view_score: view, turn });

  test("曲がり方によらず、見通しだけで決まる", () => {
    for (const turn of ["straight", "follow", "left", "right", "uturn"] as const) {
      expect(calculateEdgeCost(edge(turn), params, carProfile)).toBeCloseTo(10);
    }
    expect(calculateEdgeCost(edge("straight", 0.5), params, carProfile)).toBeCloseTo(15);
  });

  test("秒は、モードの速度で道のコストの単位に直す", () => {
    // 車系は 60km/h で走る距離、徒歩は 4.8km/h で歩く距離
    expect(secondsToCost(15, car)).toBeCloseTo(250);
    expect(secondsToCost(2, walk)).toBeCloseTo((2 * 4.8) / 3.6);
  });

  test("λ = 0 (速さの端) では交差点のコストは 0", () => {
    const noSafety = { ...params, lambda: 0 };
    expect(calculateEdgeCost(edge("right"), noSafety, carProfile)).toBe(0);
    expect(calculateEdgeCost(edge("uturn", 0), noSafety, carProfile)).toBe(0);
  });

});

describe("経路探索 (λ = 0)", () => {
  test("右折があっても距離の短い経路を選ぶ", () => {
    // a から北へ進んで交差点 x に入る。東回り (右折 → 右折) は 300m、西回り (左折 → 左折) は 340m
    //
    //            b
    //            |
    //  wn ------ t ---- en
    //  |                |
    //  w ------- x ---- e
    //            |
    //            a
    const g = osmGraph(
      { a: [0, -60], x: [0, 0], w: [-120, 0], e: [100, 0], wn: [-120, 100], en: [100, 100], t: [0, 100], b: [0, 160] },
      [["a", "x"], ["x", "w"], ["w", "wn"], ["wn", "t"], ["x", "e"], ["e", "en"], ["en", "t"], ["t", "b"]],
    );
    const cc = CrossConvert(g);
    if (cc instanceof Error) throw cc;
    const search = fold2DegreeEdges(cc);
    if (search instanceof Error) throw search;

    expect(pathFind(search, ["a"], ["b"], { ...params, lambda: 0 }, carProfile)).toContain("x_a_x_e");
  });
});

describe("道のコスト (λ = 0)", () => {
  test("時間換算・道の種類の倍率を使わず、距離そのもの", () => {
    const a = at(0, 0), b = at(0, 100);
    const road = (highway: string): App.ComputedEdge => ({
      type: "ComputedEdge", id: "r", begin: "a", end: "b", direction: "both",
      view_score: 0, width_score: 0, mix_score: 0,
      segments: [{ begin_coordinate: a, end_coordinate: b, highway, width: null, sidewalk: null, maxspeed: null, lanes: null, tags: {} }],
    } as App.ComputedEdge);
    const options = parsed(MODE_PROFILES.car, { highwayCostFactor: { service: 2 } });
    const noSafety = { ...params, lambda: 0 };
    // 生活道路 (30km/h) は時間換算で 2 倍、service は倍率でさらに 2 倍になるはずだが、λ = 0 ではどちらも 100m
    expect(calculateEdgeCost(road("residential"), noSafety, options)).toBeCloseTo(100, 0);
    expect(calculateEdgeCost(road("service"), noSafety, options)).toBeCloseTo(100, 0);
    // λ > 0 では時間換算が効く
    expect(calculateEdgeCost(road("residential"), { ...params, lambda: 0.001 }, options)).toBeGreaterThan(150);
  });
});
