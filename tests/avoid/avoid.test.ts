import { describe, expect, test } from "vitest";
import { avoidSeconds, AVOID_SECONDS, countManeuvers, NO_AVOID } from "../../src/lib/avoid";
import { createTrafficControlLookup, nodeControl } from "../../src/lib/traffic_control";
import { secondsToCost } from "../../src/lib/turn";
import { MODE_PROFILES } from "../../src/lib/mode_profiles";
import { CrossConvert } from "../../src/lib/cross_transform";
import { fold2DegreeEdges } from "../../src/lib/fold2degree";
import { transformOSMMapToOSMGraph } from "../../src/lib/osm/graph";
import { calculateEdgeCost, pathFind } from "../../src/routes/api/path-find/path_finder";
import { profileSchema } from "../../src/routes/api/path-find/query";
import type { SpeedProfile } from "../../src/routes/api/path-find/travel_speed";

/** name / defaultParameters を除いて profileSchema で parse する */
function parsedProfile(mode: keyof typeof MODE_PROFILES) {
  const { name: _name, defaultParameters: _defaultParameters, ...input } = MODE_PROFILES[mode];
  return profileSchema.parse(input);
}
const carProfile = parsedProfile("car");
const truckProfile = parsedProfile("truck");

// 平面座標 [m] で地図を作る (長岡付近)
const LAT0 = 37.4474, LNG0 = 138.8513;
const M_PER_DEG_LAT = 111195;
const at = (x: number, y: number): App.Coordinate => ({
  lat: LAT0 + y / M_PER_DEG_LAT,
  lng: LNG0 + x / (M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180)),
});

/**
 * ノードの座標 [m]・ノードのタグと、道 (way のノード列) から、Overpass の応答と同じ形のデータを作り、
 * 本物の変換 (transformOSMMapToOSMGraph) で OSM グラフにする
 */
function osmGraph(
  nodes: Record<string, [number, number, Record<string, string>?]>,
  ways: string[][],
): App.OSMGraph {
  const ids = Object.keys(nodes);
  const num = (id: string) => ids.indexOf(id) + 1;
  const elements: App.OSMData["elements"] = [
    ...ids.map((id) => {
      const [x, y, tags] = nodes[id];
      const c = at(x, y);
      return { type: "node" as const, id: num(id), lat: c.lat, lon: c.lng, ...(tags ? { tags } : {}) };
    }),
    ...ways.map((way, i) => ({ type: "way" as const, id: 1000 + i, nodes: way.map(num), tags: { highway: "residential" } })),
  ];
  const graph = transformOSMMapToOSMGraph({ elements });
  if (graph instanceof Error) throw graph;
  // ノード id を名前に付け替えて、テストで読みやすくする
  const name = (id: string) => ids[Number(id) - 1];
  const renamed: App.OSMGraph = { nodes: {}, edges: {} };
  for (const node of Object.values(graph.nodes)) {
    renamed.nodes[name(node.id)] = { ...node, id: name(node.id) };
  }
  for (const edge of Object.values(graph.edges)) {
    renamed.edges[edge.id] = { ...edge, begin: name(edge.begin), end: name(edge.end) };
  }
  return renamed;
}

/** 交差点変換と畳み込みをして、探索に使うグラフにする */
function searchGraph(graph: App.OSMGraph): App.SearchGraph {
  const cc = CrossConvert(graph);
  if (cc instanceof Error) throw cc;
  const folded = fold2DegreeEdges(cc);
  if (folded instanceof Error) throw folded;
  return folded;
}

/** 交差点 x の中の辺 (from の方向から入り、to の方向へ出る) */
function crossEdge(graph: App.SearchGraph | App.CrossConvertedGraph, x: string, from: string, to: string) {
  const edge = graph.edges[`${x}_${from}_${x}_${to}`];
  if (edge?.type !== "MapVCrossEdge") throw new Error(`交差点の辺がありません: ${x} ${from}→${to}`);
  return edge;
}

/** 道の id から、その道に沿う OSM のエッジを探す (交差点 node から neighbor へ) */
const edgeBetween = (graph: App.OSMGraph, a: string, b: string) =>
  Object.values(graph.edges).find((e) => (e.begin === a && e.end === b) || (e.begin === b && e.end === a))!.id;

const car: SpeedProfile = { kind: "motor", motorwayKmh: 100 };
const params: App.SearchParameters = { lambda: 1, view_score_weight: 0.2, width_score_weight: 0.5, mix_score_weight: 0.3 };

describe("nodeControl: ノードのタグから信号・一時停止を読む", () => {
  test("信号", () => {
    expect(nodeControl({ highway: "traffic_signals" })).toEqual({ kind: "signals" });
    expect(nodeControl({ highway: "crossing", crossing: "traffic_signals" })).toEqual({ kind: "signals" });
  });
  test("一時停止 (向きと、全方向一時停止)", () => {
    expect(nodeControl({ highway: "stop" })).toEqual({ kind: "stop", direction: undefined, all: false });
    expect(nodeControl({ highway: "stop", direction: "backward" })).toEqual({ kind: "stop", direction: "backward", all: false });
    expect(nodeControl({ highway: "stop", stop: "all" })).toEqual({ kind: "stop", direction: undefined, all: true });
  });
  test("それ以外は無し", () => {
    expect(nodeControl(undefined)).toBeUndefined();
    expect(nodeControl({ highway: "crossing" })).toBeUndefined();
  });
  test("OSM データのノードのタグがグラフのノードに入る", () => {
    const g = osmGraph({ a: [0, 0], b: [0, 50, { highway: "traffic_signals" }] }, [["a", "b"]]);
    expect(g.nodes.b.control).toEqual({ kind: "signals" });
    expect(g.nodes.a.control).toBeUndefined();
  });
});

describe("信号の判定", () => {
  /** 十字路 x。tags は交差点・道の途中に付けるタグ */
  const crossroad = (extra: Record<string, [number, number, Record<string, string>?]> = {}, xTags?: Record<string, string>) =>
    osmGraph(
      { x: [0, 0, xTags], n: [0, 50], s: [0, -50], e: [50, 0], w: [-50, 0], ...extra },
      [["s", ...Object.keys(extra).filter((k) => k.startsWith("s")), "x"].filter((v, i, a) => a.indexOf(v) === i), ["x", "n"], ["x", "e"], ["x", "w"]],
    );

  test("交差点のノードに信号があれば、どの向きから入っても信号あり", () => {
    const g = searchGraph(crossroad({}, { highway: "traffic_signals" }));
    expect(crossEdge(g, "x", "s", "n").signal).toBe(true);
    expect(crossEdge(g, "x", "e", "w").signal).toBe(true);
  });

  test("停止線の手前 (交差点から 10m) のノードに付いた信号も、その交差点の信号とみなす", () => {
    const g = searchGraph(crossroad({ s1: [0, -10, { highway: "traffic_signals" }] }));
    expect(crossEdge(g, "x", "s1", "n").signal).toBe(true);
    expect(crossEdge(g, "x", "e", "w").signal).toBe(true);
  });

  test("交差点から離れた (40m) 信号は、その交差点の信号ではない", () => {
    const g = searchGraph(crossroad({ s1: [0, -40, { highway: "traffic_signals" }] }));
    expect(crossEdge(g, "x", "s1", "n").signal).toBe(false);
  });

  test("信号が無ければ信号なし", () => {
    const g = searchGraph(crossroad());
    expect(crossEdge(g, "x", "s", "n").signal).toBe(false);
  });

  test("中央分離帯のある大きな交差点 (交差点のノードが 15m 離れて 2 つ) では、信号を 1 回だけ数える", () => {
    //        n1      n2
    //        |       |
    //  w --- j1 ---- j2 --- e     (j1 と j2 の間は 15m、どちらも信号あり)
    //        |       |
    //        s1      s2
    const g = osmGraph(
      {
        w: [-60, 0], j1: [0, 0, { highway: "traffic_signals" }], j2: [15, 0, { highway: "traffic_signals" }], e: [75, 0],
        n1: [0, 50], s1: [0, -50], n2: [15, 50], s2: [15, -50],
      },
      [["w", "j1", "j2", "e"], ["s1", "j1", "n1"], ["s2", "j2", "n2"]],
    );
    const lookup = createTrafficControlLookup(g);
    // 西から j1 に入るときは数える
    expect(lookup("j1", edgeBetween(g, "j1", "w")).signal).toBe(true);
    // j1 から続けて j2 に入るときは、同じ交差点の続きなので数えない
    expect(lookup("j2", edgeBetween(g, "j2", "j1")).signal).toBe(false);
    // 南から j2 に入るときは数える
    expect(lookup("j2", edgeBetween(g, "j2", "s2")).signal).toBe(true);
  });
});

describe("一時停止の判定", () => {
  /** T 字路 x に、南の道 (s → k → x の順の way) の k (交差点から 10m) に一時停止 */
  const tJunction = (stopTags: Record<string, string>) =>
    osmGraph(
      { s: [0, -50], k: [0, -10, stopTags], x: [0, 0], e: [50, 0], w: [-50, 0] },
      [["s", "k", "x"], ["w", "x", "e"]],
    );

  test("入る道に一時停止があれば、その向きから入るときだけ止まる", () => {
    const g = searchGraph(tJunction({ highway: "stop" }));
    expect(crossEdge(g, "x", "k", "e").stop).toBe(true);
    expect(crossEdge(g, "x", "k", "w").stop).toBe(true);
    expect(crossEdge(g, "x", "e", "w").stop).toBe(false);
    expect(crossEdge(g, "x", "w", "k").stop).toBe(false);
  });

  test("direction タグが交差点へ向かう向きなら止まる (way は s → x の順なので forward)", () => {
    const g = searchGraph(tJunction({ highway: "stop", direction: "forward" }));
    expect(crossEdge(g, "x", "k", "e").stop).toBe(true);
  });

  test("direction タグが交差点から離れる向きなら止まらない", () => {
    const g = searchGraph(tJunction({ highway: "stop", direction: "backward" }));
    expect(crossEdge(g, "x", "k", "e").stop).toBe(false);
  });
});

describe("避けたいものの罰", () => {
  const edge = (turn: App.TurnKind, signal = false, stop = false): App.MapVCrossEdge =>
    ({ type: "MapVCrossEdge", id: "c", begin: "a", end: "b", direction: "forward", view_score: 1, turn, signal, stop });

  test("どれも考慮しないなら 0 秒", () => {
    expect(avoidSeconds(edge("right", true, true), NO_AVOID)).toBe(0);
    expect(avoidSeconds(edge("right", true, true))).toBe(0);
  });

  test("曲がる罰は右折・左折・U ターンに同じだけかかり、直進・道なりにはかからない", () => {
    const avoid: App.AvoidSettings = { turn: true, signal: false, stop: false };
    expect(avoidSeconds(edge("left"), avoid)).toBe(AVOID_SECONDS.turn);
    expect(avoidSeconds(edge("right"), avoid)).toBe(AVOID_SECONDS.turn);
    expect(avoidSeconds(edge("uturn"), avoid)).toBe(AVOID_SECONDS.turn);
    expect(avoidSeconds(edge("straight"), avoid)).toBe(0);
    expect(avoidSeconds(edge("follow"), avoid)).toBe(0);
  });

  test("信号・一時停止は、ある交差点だけにかかり、考慮する項目を足し合わせる", () => {
    const all: App.AvoidSettings = { turn: true, signal: true, stop: true };
    expect(avoidSeconds(edge("straight", true, false), all)).toBe(AVOID_SECONDS.signal);
    expect(avoidSeconds(edge("right", true, true), all)).toBe(AVOID_SECONDS.turn + AVOID_SECONDS.signal + AVOID_SECONDS.stop);
    // 考慮しない項目はかからない
    expect(avoidSeconds(edge("right", true, true), { turn: false, signal: true, stop: false })).toBe(AVOID_SECONDS.signal);
  });

  test("モードの罰 (大型トラックの右折) は、設定と関係なくかかる", () => {
    const truckRight = { straight: 0, follow: 0, left: 0, right: 20, uturn: 0 };
    expect(avoidSeconds(edge("right"), NO_AVOID, truckRight)).toBe(20);
    expect(avoidSeconds(edge("left"), NO_AVOID, truckRight)).toBe(0);
    // 大型トラックの設定 (mode_profiles.ts) がこの値になっている
    expect(MODE_PROFILES.truck.turnPenaltySeconds).toEqual(truckRight);
    // ほかのモードはモードの罰なし
    expect(MODE_PROFILES.car.turnPenaltySeconds).toBeUndefined();
  });

  test("λ = 0 (最短距離) でも、避けたいものの罰はかかる", () => {
    const avoid: App.AvoidSettings = { turn: false, signal: true, stop: false };
    const cost = calculateEdgeCost(edge("straight", true), { ...params, lambda: 0, avoid }, carProfile);
    expect(cost).toBeCloseTo(secondsToCost(AVOID_SECONDS.signal, car));
  });
});

describe("経路探索", () => {
  /**
   * a から北へ進んで交差点 x に入り、b へ行く。
   * - 西回り: x で左折、t で左折 (300m)
   * - まっすぐ: x から北へ、途中で東へふくらんでから t へ戻る (約 403m、交差点ではどちらも直進)
   */
  const turnOrStraight = () =>
    searchGraph(osmGraph(
      {
        a: [0, -60], x: [0, 0], w: [-50, 0], wn: [-50, 200], t: [0, 200], b: [0, 260],
        p1: [0, 40], p2: [150, 100], p3: [0, 160],
      },
      [["a", "x"], ["x", "w", "wn", "t"], ["x", "p1", "p2", "p3", "t"], ["t", "b"]],
    ));

  test("考慮しないなら、曲がっても短い経路", () => {
    const path = pathFind(turnOrStraight(), ["a"], ["b"], { ...params, lambda: 0 }, carProfile);
    expect(path).toContain("x_a_x_w");
    expect(countManeuvers(turnOrStraight(), path)).toBeDefined();
  });

  test("曲がるのを考慮するなら、長くてもまっすぐな経路 (最短距離のときも)", () => {
    const graph = turnOrStraight();
    const avoid: App.AvoidSettings = { turn: true, signal: false, stop: false };
    const path = pathFind(graph, ["a"], ["b"], { ...params, lambda: 0, avoid }, carProfile);
    expect(path).toContain("x_a_x_p1");
    expect(countManeuvers(graph, path).turns).toBe(0);
  });

  /**
   * a から北へ x に入り、b へ行く。どちらの回り方も x と t で 1 回ずつ曲がる。
   * - 東回り (300m): 途中の交差点 e に信号がある
   * - 西回り (340m): 信号なし
   */
  const signalOrNot = () =>
    searchGraph(osmGraph(
      {
        a: [0, -60], x: [0, 0], w: [-120, 0], wn: [-120, 100], t: [0, 100], b: [0, 160],
        e1: [50, 0], e: [100, 0, { highway: "traffic_signals" }], en: [100, 100], spur: [150, 0],
      },
      [["a", "x"], ["x", "w", "wn", "t"], ["x", "e1", "e", "en", "t"], ["e", "spur"], ["t", "b"]],
    ));

  test("信号を考慮するなら、少し長くても信号の無い経路", () => {
    const graph = signalOrNot();
    const shortest = pathFind(graph, ["a"], ["b"], { ...params, lambda: 0 }, carProfile);
    expect(countManeuvers(graph, shortest).signals).toBe(1);

    const avoid: App.AvoidSettings = { turn: false, signal: true, stop: false };
    const path = pathFind(graph, ["a"], ["b"], { ...params, lambda: 0, avoid }, carProfile);
    expect(countManeuvers(graph, path).signals).toBe(0);
    expect(path).toContain("x_a_x_w");
  });

  test("大型トラックは、何も考慮しない設定でも、同じ長さなら右折より左折を選ぶ", () => {
    // 西回り (左折 → 左折) と東回り (右折 → 右折) が同じ 300m
    const graph = searchGraph(osmGraph(
      { a: [0, -60], x: [0, 0], w: [-100, 0], e: [100, 0], wn: [-100, 100], en: [100, 100], t: [0, 100], b: [0, 160] },
      [["a", "x"], ["x", "w", "wn", "t"], ["x", "e", "en", "t"], ["t", "b"]],
    ));
    const path = pathFind(graph, ["a"], ["b"], params, truckProfile);
    expect(path).toContain("x_a_x_w");
    expect(countManeuvers(graph, path).rightTurns).toBe(0);
  });
});
