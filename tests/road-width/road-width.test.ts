import { describe, expect, test, vi } from "vitest";
import { applyGsiWidths, applyGsiWidthsToSegments, GsiRoadIndex, isKnownWidth, isPassableByWidth, MATCH_HIGHWAYS, measureWidthCoverage, removeNarrowEdges } from "../../src/lib/road_width";
import { parseGsiRoadTile, widthClassToMeters, type GsiRoadSegment } from "../../src/lib/gsi/parse";
import { coordinateToTile, requireGsiRoadSegments, requireGsiRoadSegmentsForTiles, tileKey, tilesAlongPath, tilesForBoundary, type GsiTile } from "../../src/lib/gsi";
import { cachedFetcher, type CacheManager, type DataFetcher } from "$lib/utils/cache";

const feature = (coords: number[][], props: Record<string, unknown>) => ({
  type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: props,
});

describe("widthClassToMeters", () => {
  test("幅員区分を区分の内側の代表値に直す (しきい値との大小関係が区分と一致する)", () => {
    expect(widthClassToMeters("3m未満")).toBeLessThan(3);
    const w1 = widthClassToMeters("3m-5.5m未満")!;
    expect(w1).toBeGreaterThanOrEqual(3);
    expect(w1).toBeLessThan(5.5);
    expect(widthClassToMeters("5.5m-13m未満")).toBeGreaterThanOrEqual(5.5);
    expect(widthClassToMeters("不明")).toBeUndefined();
  });
});

describe("parseGsiRoadTile", () => {
  test("通常部の線だけを区間に分解する (庭園路・徒歩道は使わない)", () => {
    const segs = parseGsiRoadTile({
      type: "FeatureCollection",
      features: [
        feature([[138.85, 37.45], [138.851, 37.45], [138.852, 37.45]], { type: "通常部", rnkWidth: "5.5m-13m未満" }),
        feature([[138.85, 37.46], [138.851, 37.46]], { type: "庭園路", rnkWidth: "5.5m-13m未満" }),
        feature([[138.85, 37.47], [138.851, 37.47]], { type: "徒歩道", rnkWidth: "3m未満" }),
      ],
    });
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ begin: { lat: 37.45, lng: 138.85 }, width: 8 });
  });
});

describe("GsiRoadIndex.findWidth", () => {
  // 東西に走る国土地理院の線 (lat 37.45)
  const index = new GsiRoadIndex([
    { begin: { lat: 37.45, lng: 138.85 }, end: { lat: 37.45, lng: 138.86 }, width: 8 },
  ]);
  const northOf = (m: number) => 37.45 + m / 111195;

  test("近くて向きが同じ OSM の区間には幅員を移す", () => {
    expect(index.findWidth({ lat: northOf(5), lng: 138.852 }, { lat: northOf(5), lng: 138.853 })).toBe(8);
    // 逆向きでも同じ線とみなす
    expect(index.findWidth({ lat: northOf(5), lng: 138.853 }, { lat: northOf(5), lng: 138.852 })).toBe(8);
  });
  test("離れている (12m 超) 区間には移さない", () => {
    expect(index.findWidth({ lat: northOf(20), lng: 138.852 }, { lat: northOf(20), lng: 138.853 })).toBeUndefined();
  });
  test("向きが大きく違う (交差する道) 区間には移さない", () => {
    expect(index.findWidth({ lat: northOf(-20), lng: 138.855 }, { lat: northOf(20), lng: 138.855 })).toBeUndefined();
  });
});

describe("applyGsiWidths / removeNarrowEdges", () => {
  const makeGraph = (): App.OSMGraph => ({
    nodes: {
      a: { type: "MapNode", id: "a", coordinate: { lat: 37.45, lng: 138.851 }, edges: ["e1", "e2", "e3"] },
      b: { type: "MapNode", id: "b", coordinate: { lat: 37.45, lng: 138.852 }, edges: ["e1", "e2", "e3"] },
    },
    edges: {
      e1: { type: "OSMEdge", id: "e1", begin: "a", end: "b", highway: "residential", width: null, sidewalk: null, direction: "both", maxspeed: null, lanes: null, tags: {} },
      e2: { type: "OSMEdge", id: "e2", begin: "a", end: "b", highway: "residential", width: 12, sidewalk: null, direction: "both", maxspeed: null, lanes: null, tags: {} },
      e3: { type: "OSMEdge", id: "e3", begin: "a", end: "b", highway: "footway", width: null, sidewalk: null, direction: "both", maxspeed: null, lanes: null, tags: {} },
    },
  });
  const index = new GsiRoadIndex([{ begin: { lat: 37.45, lng: 138.85 }, end: { lat: 37.45, lng: 138.86 }, width: 4 }]);

  test("幅が分からない車道にだけ補う (OSM の width タグと歩道はそのまま)", () => {
    const graph = makeGraph();
    expect(applyGsiWidths(graph, index)).toBe(1);
    expect(graph.edges.e1.width).toBe(4);
    expect(graph.edges.e2.width).toBe(12);
    expect(graph.edges.e3.width).toBeNull();
  });

  test("下限より狭い道を取り除き、一方通行は下限が緩い", () => {
    const limit = { twoWay: 5.5, oneWay: 3.0 };
    const graph = makeGraph();
    applyGsiWidths(graph, index);
    expect(removeNarrowEdges(graph, limit)).toBe(1);
    expect(Object.keys(graph.edges).sort()).toEqual(["e2", "e3"]);
    expect(graph.nodes.a.edges).not.toContain("e1");

    const oneway = makeGraph();
    applyGsiWidths(oneway, index);
    oneway.edges.e1.direction = "forward";
    expect(removeNarrowEdges(oneway, limit)).toBe(0);
  });

  test("幅不明の表し方 (null / -1 / NaN) によらず、幅不明として扱う", () => {
    expect([null, undefined, -1, 0, NaN].map(isKnownWidth)).toEqual([false, false, false, false, false]);
    expect(isKnownWidth(4)).toBe(true);

    const graph = makeGraph();
    graph.edges.e1.width = -1;
    expect(applyGsiWidths(graph, index)).toBe(1);
    expect(graph.edges.e1.width).toBe(4);

    const unknown = makeGraph();
    unknown.edges.e1.width = -1;
    expect(removeNarrowEdges(unknown, { twoWay: 5.5, oneWay: 3.0 })).toBe(0);
  });

  test("道を取り除いてつながる道が無くなったノードも取り除く", () => {
    const graph = makeGraph();
    graph.edges.e2.width = 2;
    graph.edges.e3.width = 2;
    applyGsiWidths(graph, index);
    expect(removeNarrowEdges(graph, { twoWay: 5.5, oneWay: 3.0 })).toBe(3);
    expect(graph.nodes).toEqual({});
  });

  test("幅員の網羅率は、車両が通る道のうち幅が分かっている区間の割合", () => {
    const graph = makeGraph();
    // e1 (幅不明) と e2 (12m) が対象。e3 は歩道なので数えない
    expect(measureWidthCoverage(graph)).toEqual({ known: 1, total: 2, ratio: 0.5 });
    applyGsiWidths(graph, index);
    expect(measureWidthCoverage(graph)).toEqual({ known: 2, total: 2, ratio: 1 });
    expect(measureWidthCoverage({ nodes: {}, edges: {} }).ratio).toBeNull();
  });

  test("fold 後の区間にも幅員を補い、最小幅で下限判定できる", () => {
    const graph: App.SearchGraph = {
      nodes: {
        a: { type: "MapVCrossNode", id: "a", coordinate: { lat: 37.45, lng: 138.851 }, edges: ["e1"], group_nodes: ["a"] },
        b: { type: "MapVCrossNode", id: "b", coordinate: { lat: 37.45, lng: 138.852 }, edges: ["e1"], group_nodes: ["b"] },
      },
      edges: {
        e1: {
          type: "FoldedEdge", id: "e1", begin: "a", end: "b", direction: "both",
          segments: [
            { begin_coordinate: { lat: 37.45, lng: 138.851 }, end_coordinate: { lat: 37.45, lng: 138.852 }, highway: "residential", width: null, sidewalk: null, tags: {} },
          ],
        },
      },
    };
    const edge = graph.edges.e1;
    if (edge.type !== "FoldedEdge") throw new Error("unexpected");
    expect(applyGsiWidthsToSegments(graph, index)).toBe(1);
    expect(edge.segments[0].width).toBe(4);
    expect(isPassableByWidth(edge.segments, "both", { twoWay: 5.5, oneWay: 3.0 })).toBe(false);
    expect(isPassableByWidth(edge.segments, "forward", { twoWay: 5.5, oneWay: 3.0 })).toBe(true);
    expect(isPassableByWidth([{ width: null }], "both", { twoWay: 5.5, oneWay: 3.0 })).toBe(true);
    expect(isPassableByWidth(edge.segments, "both", undefined)).toBe(true);
  });

  test("幅員を補う対象は車両が通る道", () => {
    expect(MATCH_HIGHWAYS.has("residential")).toBe(true);
    expect(MATCH_HIGHWAYS.has("footway")).toBe(false);
  });
});

describe("タイル", () => {
  test("長岡駅のタイル番号", () => {
    expect(coordinateToTile(37.448016, 138.853301)).toEqual({ x: 58045, y: 25406 });
  });
  test("範囲を覆うタイルを列挙する", () => {
    const tiles = tilesForBoundary({ minLat: 37.4375, maxLat: 37.453125, minLng: 138.84375, maxLng: 138.859375 });
    expect(tiles.length).toBeGreaterThan(4);
    expect(tiles).toContainEqual({ x: 58045, y: 25406 });
  });

  test("キャッシュが無いタイルだけ取得し、取得に失敗したタイルは飛ばして続ける", async () => {
    const saved: string[] = [];
    const fetchTile = {
      fetch: vi.fn(async (tile: { x: number; y: number }) => {
        if (tile.x % 2 === 0) throw new Error("network");
        return [
          // feature([[138.85, 37.45], [138.851, 37.45]], { type: "通常部", rnkWidth: "3m未満" })
          { begin: { lat: 37.45, lng: 138.85 }, end: { lat: 37.45, lng: 138.851 }, width: 2 },
        ] as GsiRoadSegment[];
      }),
      instantFetch: async (tile: { x: number; y: number }) => null,
    }
    const cache = {
      read: async (tile: { x: number; y: number }) => (tile.x === 58045 ? [] : null),
      save: async (tile: { x: number; y: number }, segments: GsiRoadSegment[]) => { saved.push(`${tile.x}/${tile.y}`); },
    }
    const tileFetcher = cachedFetcher([cache], fetchTile);
    const segments = await requireGsiRoadSegments(
      { minLat: 37.44, maxLat: 37.442, minLng: 138.85, maxLng: 138.86 },
      tileFetcher
    );
    expect(fetchTile.fetch).not.toHaveBeenCalledWith(expect.objectContaining({ x: 58045 }));
    expect(saved.every((key) => Number(key.split("/")[0]) % 2 === 1)).toBe(true);
    expect(segments.length).toBe(saved.length);
  });

  const bigBoundary = { minLat: 37.4375, maxLat: 37.453125, minLng: 138.84375, maxLng: 138.859375 };

  test("タイル数が上限を超えるときは取得せず、幅員なしで続ける", async () => {
    const fetchTile = vi.fn(async () => ([] as GsiRoadSegment[]));
    const tileFetcher = { fetch: fetchTile, instantFetch: async () => null };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    const segments = await requireGsiRoadSegments(bigBoundary, tileFetcher, { maxTiles: 4 });
    expect(segments).toEqual([]);
    expect(fetchTile).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("時間の上限を過ぎたら残りのタイルは取得しない", async () => {
    const fetchTile = vi.fn(async () => ([] as GsiRoadSegment[]));
    const tileFetcher = { fetch: fetchTile, instantFetch: async () => null };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    await requireGsiRoadSegments(bigBoundary, tileFetcher, { budgetMs: 0 });
    expect(fetchTile).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("tilesAlongPath", () => {
  test("1 点ならその点の周り 3×3 枚", () => {
    const tiles = tilesAlongPath([{ lat: 37.448016, lng: 138.853301 }]);
    expect(tiles).toHaveLength(9);
    expect(tiles).toContainEqual({ x: 58045, y: 25406 });
  });
  test("長い区間の途中のタイルも取りこぼさない", () => {
    // 東西に約 5km の 1 区間 (頂点は両端だけ)
    const a = { lat: 37.45, lng: 138.85 }, b = { lat: 37.45, lng: 138.91 };
    const keys = new Set(tilesAlongPath([a, b], 0).map(tileKey));
    const from = coordinateToTile(a.lat, a.lng), to = coordinateToTile(b.lat, b.lng);
    for (let x = from.x; x <= to.x; x++) {
      expect(keys.has(tileKey({ x, y: from.y }))).toBe(true);
    }
  });
});

describe("requireGsiRoadSegmentsForTiles", () => {
  test("時間の上限を過ぎても、キャッシュ済みのタイルは使う (新しくは取得しない)", async () => {
    const fetchTile: DataFetcher<GsiTile, GsiRoadSegment[]> = {
      fetch: vi.fn(async () => [] as GsiRoadSegment[]),
      instantFetch: vi.fn(async () => null),
    };
    const cache: CacheManager<GsiTile, GsiRoadSegment[]> = {
      read: async (tile) => (tile.x === 1 ? [cachedSegment] : null),
      save: async () => { }
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    const cachedSegment = { begin: { lat: 0, lng: 0 }, end: { lat: 0, lng: 0.001 }, width: 4 };
    const segments = await requireGsiRoadSegmentsForTiles(
      [{ x: 1, y: 1 }, { x: 2, y: 1 }],
      cachedFetcher([cache], fetchTile),
      { budgetMs: 0 },
    );
    expect(segments).toEqual([cachedSegment]);
    expect(fetchTile.fetch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
