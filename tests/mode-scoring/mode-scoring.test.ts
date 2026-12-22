import { describe, expect, test } from "vitest";
import { scoreMix, scoreWidth } from "../../src/lib/mode_scoring";
import { MODE_IDS, MODE_PROFILES } from "../../src/lib/mode_profiles";
import { profileSchema } from "../../src/routes/api/path-find/query";
import { CalculateCost } from "../../src/lib/cost_calculator";
import { pathFind } from "../../src/routes/api/path-find/path_finder";

function parseModeProfile(id: (typeof MODE_IDS)[number]) {
  // profileSchema に無い name / defaultParameters を除いてから parse する
  const input = Object.fromEntries(
    Object.entries(MODE_PROFILES[id]).filter(
      ([key]) => key !== "name" && key !== "defaultParameters",
    ),
  );
  return profileSchema.parse(input);
}

const parsedProfiles = Object.fromEntries(
  MODE_IDS.map((id) => [id, parseModeProfile(id)]),
);
const { walk, bicycle, car, motorcycle, truck } = parsedProfiles;

describe("scoreWidth", () => {
  test("車は対向車とすれ違える 5.5m (国土地理院の「歩道のある 2 車線」) 以上で満点。多車線でもそれ以上は上げない", () => {
    expect(scoreWidth(car, 2)).toBe(0.1);
    expect(scoreWidth(car, 4)).toBe(0.4);
    expect(scoreWidth(car, 5.5)).toBe(1.0);
    expect(scoreWidth(car, 8)).toBe(1.0);
    expect(scoreWidth(car, 15)).toBe(1.0);
  });
  test("車線数が 2 以上なら、幅にかかわらず、どのモードでも満点", () => {
    for (const profile of [walk, bicycle, car, motorcycle, truck]) {
      expect(scoreWidth(profile, 4, { lanes: 2 })).toBe(1.0);
      expect(scoreWidth(profile, undefined, { lanes: 4 })).toBe(1.0);
    }
    // 1 車線なら幅で決める
    expect(scoreWidth(car, 4, { lanes: 1 })).toBe(0.4);
  });
  test("一方通行は対向車が来ないので、1 台通れる幅で決める", () => {
    expect(scoreWidth(car, 4, { oneWay: true })).toBe(1.0);
    expect(scoreWidth(car, 2, { oneWay: true })).toBe(0.4);
    expect(scoreWidth(car, 2, { oneWay: true })!).toBeGreaterThan(scoreWidth(car, 2)!);
    // 徒歩・自転車は一方通行でも車とすれ違う・追い越されるので同じ
    expect(scoreWidth(walk, 4, { oneWay: true })).toBe(scoreWidth(walk, 4));
  });
  test("バイクは車より狭い道でもすれ違える", () => {
    expect(scoreWidth(motorcycle, 4)!).toBeGreaterThan(scoreWidth(car, 4)!);
    expect(scoreWidth(motorcycle, 2)!).toBeGreaterThan(scoreWidth(car, 2)!);
    expect(scoreWidth(motorcycle, 8)).toBe(1.0);
  });
  test("大型トラックは車より厳しく、大型車どうしがすれ違える 6.5m 以上で満点", () => {
    expect(scoreWidth(truck, 4)!).toBeLessThan(scoreWidth(car, 4)!);
    expect(scoreWidth(truck, 6)!).toBeLessThan(scoreWidth(car, 6)!);
    expect(scoreWidth(truck, 6.5)).toBe(1.0);
    // 国土地理院の 5.5〜13m の区分 (代表値 8.0m) は満点
    expect(scoreWidth(truck, 8)).toBe(1.0);
    // 一方通行は 3.5m 以上で満点
    expect(scoreWidth(truck, 3.2, { oneWay: true })).toBe(0.7);
    expect(scoreWidth(truck, 4, { oneWay: true })).toBe(1.0);
  });
  test("自転車は、車がすぐ横を追い越していく 3〜5.5m が一番低い", () => {
    expect(scoreWidth(bicycle, 4)!).toBeLessThan(scoreWidth(bicycle, 2)!);
    expect(scoreWidth(bicycle, 2)!).toBeLessThan(scoreWidth(bicycle, 8)!);
  });
  test("段の並び順に依存しない (昇順で定義しても同じ結果)", () => {
    const ascending = { ...car, widthScoring: [...car.widthScoring].reverse() };
    for (const width of [2, 4, 8, 15]) {
      expect(scoreWidth(ascending, width)).toBe(scoreWidth(car, width));
    }
  });
  test("幅も車線数も分からない場合と、定義が無いモードは従来の計算に任せる (undefined)", () => {
    expect(scoreWidth(car, undefined)).toBeUndefined();
    expect(scoreWidth(car, -1)).toBeUndefined();
    const withoutWidthScoring = { ...car, widthScoring: undefined } as unknown as typeof car;
    expect(scoreWidth(withoutWidthScoring, 8)).toBeUndefined();
  });
});

describe("scoreMix", () => {
  test("徒歩は歩行者専用の道が最も高く、幹線 (歩道があることが多い) は住宅地の道より高い", () => {
    expect(scoreMix(walk, undefined, "footway")).toBe(1.0);
    expect(scoreMix(walk, undefined, "primary")!).toBeGreaterThan(scoreMix(walk, undefined, "residential")!);
  });
  test("自転車は自転車道が最も高く、幹線 (車が速い) は住宅地の道より低い", () => {
    expect(scoreMix(bicycle, undefined, "cycleway")).toBe(1.0);
    expect(scoreMix(bicycle, undefined, "primary")!).toBeLessThan(scoreMix(bicycle, undefined, "residential")!);
  });
  test("載っていない種別は既定値", () => {
    expect(scoreMix(walk, undefined, "raceway")).toBe(walk.mixScoringDefault);
  });
  test("歩道タグがある道と、定義が無いモード (車系) は従来の計算に任せる (undefined)", () => {
    expect(scoreMix(walk, "both", "residential")).toBeUndefined();
    expect(scoreMix(car, undefined, "residential")).toBeUndefined();
  });
});

describe("MODE_PROFILES のスコア", () => {
  test("徒歩と自転車は同じ重みで、違いはスコアの中身で出す", () => {
    expect(MODE_PROFILES.walk.defaultParameters).toEqual(MODE_PROFILES.bicycle.defaultParameters);
    expect(walk.mixScoringByWidth).not.toEqual(bicycle.mixScoringByWidth);
    expect(walk.mixScoringByHighway).not.toEqual(bicycle.mixScoringByHighway);
    // 徒歩は広い道ほど高く、自転車は狭い道ほど高い
    const wideWalk = walk.mixScoringByWidth.find((step) => step.minWidth === 5.5)!;
    const wideBicycle = bicycle.mixScoringByWidth.find((step) => step.minWidth === 5.5)!;
    expect(wideWalk.withoutSidewalk).toBeGreaterThan(wideBicycle.withoutSidewalk);
    const narrowWalk = walk.mixScoringByWidth.find((step) => step.minWidth === 0)!;
    const narrowBicycle = bicycle.mixScoringByWidth.find((step) => step.minWidth === 0)!;
    expect(narrowWalk.withoutSidewalk).toBeLessThan(narrowBicycle.withoutSidewalk);
    expect(walk.mixScoringByHighway.footway).toBeGreaterThan(bicycle.mixScoringByHighway.footway);
    expect(walk.mixScoringByHighway.primary).toBeGreaterThan(bicycle.mixScoringByHighway.primary);
  });
});

/** 1 区間だけの FoldedEdge */
function folded(id: string, begin: App.Coordinate, end: App.Coordinate, highway: string, width: number | null): App.FoldedEdge {
  return {
    type: "FoldedEdge", id, begin: `${id}-b`, end: `${id}-e`, direction: "both",
    segments: [{ begin_coordinate: begin, end_coordinate: end, highway, width, sidewalk: null, tags: {} }],
  };
}

describe("CalculateCost", () => {
  test("モードの定義を渡すと、幅が分かる道は実際の幅でスコアを付ける", () => {
    const edge = folded("e", { lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }, "residential", 8);
    const common = CalculateCost(edge);
    const forCar = CalculateCost(edge, car);
    if (common instanceof Error || forCar instanceof Error) throw new Error("unexpected");
    expect(common.width_score).toBe(1.0);
    expect(forCar.width_score).toBe(1.0);
    const narrow = CalculateCost(folded("e", { lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }, "residential", 4), car);
    if (narrow instanceof Error) throw new Error("unexpected");
    expect(narrow.width_score).toBe(0.4);
  });
  test("区間の lanes タグと一方通行が幅員スコアに効く", () => {
    const base = folded("e", { lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }, "residential", 4);
    const twoLanes = { ...base, segments: base.segments.map((s) => ({ ...s, lanes: 2 })) };
    const oneWay = { ...base, direction: "forward" as const };
    const scoreOf = (edge: App.FoldedEdge) => {
      const computed = CalculateCost(edge, car);
      if (computed instanceof Error) throw new Error("unexpected");
      return computed.width_score;
    };
    expect(scoreOf(base)).toBe(0.4);
    expect(scoreOf(twoLanes)).toBe(1.0);
    expect(scoreOf(oneWay)).toBe(1.0);
  });
  test("定義を渡さない場合 (mode なしの API) は従来どおり", () => {
    const edge = folded("e", { lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }, "footway", null);
    const common = CalculateCost(edge);
    if (common instanceof Error) throw new Error("unexpected");
    expect(common.mix_score).toBe(0.1);
  });
});

describe("pathFind: モードごとのスコアで経路が変わる", () => {
  // A → B に、住宅地の道 (直進) と、約 1.1 倍の長さの歩行者用の道 (C 経由) がある
  const A = { lat: 0, lng: 0 }, B = { lat: 0, lng: 0.001 }, C = { lat: 0.00023, lng: 0.0005 };
  function graph(): App.SearchGraph {
    const node = (id: string, coordinate: App.Coordinate, edges: string[]): App.SplittedNode => ({ type: "SplittedNode", id, coordinate, edges });
    const edge = (id: string, begin: string, end: string, from: App.Coordinate, to: App.Coordinate, highway: string) =>
      ({ ...folded(id, from, to, highway, null), begin, end });
    return {
      nodes: { A: node("A", A, ["AB", "AC"]), B: node("B", B, ["AB", "CB"]), C: node("C", C, ["AC", "CB"]) },
      edges: {
        AB: edge("AB", "A", "B", A, B, "residential"),
        AC: edge("AC", "A", "C", A, C, "footway"),
        CB: edge("CB", "C", "B", C, B, "footway"),
      },
    };
  }

  test("徒歩は少し遠くても歩行者用の道を選ぶ", () => {
    const path = pathFind(graph(), ["A"], ["B"], MODE_PROFILES.walk.defaultParameters, walk);
    expect(path).toEqual(["AC", "CB"]);
  });
  test("自転車は同じ重みでも住宅地の道を選ぶ (歩行者用の道の評価が徒歩より低い)", () => {
    const path = pathFind(graph(), ["A"], ["B"], MODE_PROFILES.bicycle.defaultParameters, bicycle);
    expect(path).toEqual(["AB"]);
  });
});
