import { expect, test, vi } from "vitest";

/**
 * doPathFind が探索をやり直すとき、PLATEAU の見通しが交差点の視界スコアに何回掛かるかを確かめる。
 *
 * 大型トラック以外のモードは、交差点変換したグラフをパス間で共有する。
 * 見通しは applyIntersectionVisibility で view_score に掛け算される。
 * 正しくは、何回探索しても「角度スコア × 見通し度」が 1 回分だけ掛かっているはず。
 */

const { env, osmFetch, requirePlateauObstacles, applyCalls } = vi.hoisted(() => ({
  env: { OSM_CACHE_DIR: "/tmp/procon-test-cache" } as Record<string, string | undefined>,
  osmFetch: vi.fn(),
  requirePlateauObstacles: vi.fn(),
  applyCalls: [] as { graph: unknown; viewScoreAfter: number | undefined }[],
}));

vi.mock("$env/dynamic/private", () => ({ env }));
vi.mock("../../src/lib/osm", () => ({ getOsmDataFetcher: () => ({ fetch: osmFetch }) }));
vi.mock("../../src/lib/gsi/gsi-fetcher", () => ({ fetchGsiRoadTile: {} }));
vi.mock("../../src/lib/gsi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/gsi")>()),
  // 幅員は使わない (タイルの集合だけが増えて、探索のやり直しが起きる)
  requireGsiRoadSegmentsForTiles: async () => [],
}));
vi.mock("../../src/lib/plateau/plateau-fetcher", () => ({
  fetchPlateauMesh: {},
  isPlateauEnabled: () => true,
}));
vi.mock("../../src/lib/plateau", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/plateau")>()),
  requirePlateauObstacles,
}));
// 本物の applyIntersectionVisibility を呼び、呼ばれるたびに対象の辺の view_score を記録する
vi.mock("../../src/lib/intersection_view", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/intersection_view")>();
  return {
    ...actual,
    applyIntersectionVisibility: (graph: App.SearchGraph, visibility: ReadonlyMap<string, number>) => {
      const applied = actual.applyIntersectionVisibility(graph, visibility);
      const edge = graph.edges[WEST_EAST_EDGE_ID];
      applyCalls.push({ graph, viewScoreAfter: edge?.type === "MapVCrossEdge" ? edge.view_score : undefined });
      return applied;
    },
  };
});

import { doPathFind } from "../../src/routes/api/path-find/pathFind";
import { profileSchema } from "../../src/routes/api/path-find/query";
import { MODE_PROFILES } from "../../src/routes/api/path-find/mode_profiles";
import { RequestContext } from "../../src/lib/tracing/requestContext";
import { coordinateToMesh } from "../../src/lib/plateau";

const { name: _name, defaultParameters: _defaultParameters, ...carProfileInput } = MODE_PROFILES.car;
const CAR_PROFILE = profileSchema.parse(carProfileInput);

// intersection_view.ts の toXY と同じ近似で、メートルを度に直す
const EARTH_RADIUS_M = 6371008.8;
const LAT0 = 37.441;
const LNG0 = 138.851;
const COS_LAT0 = Math.cos((LAT0 * Math.PI) / 180);
const mToLat = (m: number) => (m / EARTH_RADIUS_M) * (180 / Math.PI);
const mToLng = (m: number) => mToLat(m) / COS_LAT0;

/** T 字路 X を原点とする平面座標 [m] → 緯度経度 */
const X_LNG = LNG0 + mToLng(100);
const at = (eastM: number, northM: number) => ({ lat: LAT0 + mToLat(northM), lng: X_LNG + mToLng(eastM) });

// ノード: 1 (西端) - 2 (T 字路 X) - 3 (東端)、2 - 4 (北へ分かれる道)
const NODES: Record<number, { lat: number; lng: number }> = {
  1: at(-100, 0),
  2: at(0, 0),
  3: at(3500, 0),
  4: at(0, 100),
};
// CrossConvert が作る、X の中を西から入って東へ出る辺の id (経路はこの向きに通る)
const WEST_EAST_EDGE_ID = "2_1_2_3";

const osmData: App.OSMData = {
  elements: [
    ...Object.entries(NODES).map(([id, c]) => ({ type: "node" as const, id: Number(id), lat: c.lat, lon: c.lng })),
    { type: "way", id: 100, nodes: [1, 2, 3], tags: { highway: "residential" } },
    { type: "way", id: 101, nodes: [2, 4], tags: { highway: "residential" } },
  ],
};

/**
 * X の北西の角にある小さな建物 (東西 -4〜-1m、南北 3〜5m)。
 * 西から進入したとき (目の位置は X の 5m 西)、北の道の 10m・20m 先はさえぎられ、30m 先は見通せる。
 * 東から進入したときは、北の道の 3 点とも見通せる。
 */
const building = [at(-4, 3), at(-1, 3), at(-1, 5), at(-4, 5), at(-4, 3)].flatMap((c) => [c.lng, c.lat]);

osmFetch.mockResolvedValue(osmData);
requirePlateauObstacles.mockImplementation(async (meshes: string[]) => ({
  heightM: 1.2,
  obstacles: [{ ring: building, height: 6 }],
  // 要求されたメッシュはすべて建物データが取れたものとする
  coveredMeshes: new Set(meshes),
}));

test("前提: T 字路は始点と同じメッシュにあり、1 回目の探索から建物データの範囲に入る", () => {
  const begin = at(-80, 0);
  expect(coordinateToMesh(NODES[2].lat, NODES[2].lng)).toBe(coordinateToMesh(begin.lat, begin.lng));
});

test("探索をやり直しても、交差点の見通しは view_score に 1 回だけ掛かる", async () => {
  applyCalls.length = 0;
  const ctx = new RequestContext(new Date(), "POST", "http://localhost/api/path-find");
  const parameters = { lambda: 1, mix_score_weight: 0.3, view_score_weight: 0.2, width_score_weight: 0.5 };

  const result = await doPathFind(ctx, { begin: at(-80, 0), end: at(3480, 0), parameters, profile: CAR_PROFILE });
  expect(result.found).toBe(true);

  // 経路の周りのタイルを足して、少なくとも 2 回探索している
  expect(applyCalls.length).toBeGreaterThanOrEqual(2);
  // パスごとに共有グラフを複製するので、毎回別のグラフに掛かる
  expect(new Set(applyCalls.map((c) => c.graph)).size).toBe(applyCalls.length);

  const scores = applyCalls.map((c) => c.viewScoreAfter);
  console.info("西→東の辺の view_score (applyIntersectionVisibility を呼んだ後):", scores);

  // 視界スコアは西から進入したときの見通し度 1/3。
  // 何回探索しても 1/3 のままであるべき
  for (const score of scores) {
    expect(score).toBeCloseTo(1 / 3, 6);
  }
});
