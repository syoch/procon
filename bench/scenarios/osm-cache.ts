import { setTimeout as sleep } from "node:timers/promises";

import type { OsmDataFetcher } from "../../src/lib/osm";
import { boundaryCacheKey, boundaryCovers, divideBoundary, type Boundary } from "../../src/lib/osm/boundary";
import { deltaLatitude, deltaLongitude } from "../../src/lib/osm/grid";
import { mergeOSMData, splitOSMData, trimOSMData } from "../../src/lib/osm/osm-data";
import { cachedArrayFetcher, mapFetcher, ongoingDedupedFetcher, switchFetcher, TableCache, type Fetcher } from "../../src/lib/utils/cache";
import { fixtureBoundary, loadFixture } from "../lib/data";
import { delayedCache } from "../lib/delayed-cache";
import { runContextIterations, summarizeContexts, summarizeTimingTotals } from "../lib/harness";
import { mockTransferTimeMs, type MockFetchTiming } from "../lib/mock-osm-fetcher";
import type { Scenario, ScenarioResult } from "./types";

/** 外部 Overpass を想定した固定待ちと回線速度 (試験 VM の実測からフィット) */
const EXT_TIMING: MockFetchTiming = { fixedWaitMs: 1550, lineSpeedBps: 16_000_000 };
/** 自前 Overpass を想定した固定待ちと回線速度 (試験 VM の実測からフィット) */
const SELF_TIMING: MockFetchTiming = { fixedWaitMs: 120, lineSpeedBps: 288_000_000 };
/** 高速なメモリキャッシュのセル数 */
const TABLE_CACHE_CELLS = 4;
/** 少しだけ遅延を含むメモリキャッシュのセル数 */
const DELAYED_CACHE_CELLS = 16;
const DELAYED_CACHE_MS = { readMs: 2, saveMs: 3 };
/** 探索リクエストを送る間隔 [ms] */
const REQUEST_INTERVAL_MS = 50;

/** 1 イテレーションで取得する 3 つのセル範囲 [latStart, latEnd) × [lngStart, lngEnd) */
const SEARCH_RANGES = [
  { lat: [0, 3], lng: [0, 2] },
  { lat: [0, 2], lng: [0, 3] },
  { lat: [0, 4], lng: [2, 4] },
] as const;

type SearchQuery = {
  name: string;
  boundary: Boundary;
};

function rangeBoundary(range: { lat: readonly [number, number]; lng: readonly [number, number] }, grid: Boundary): Boundary {
  const latCells = Math.round((grid.maxLat - grid.minLat) / deltaLatitude);
  const lngCells = Math.round((grid.maxLng - grid.minLng) / deltaLongitude);
  return {
    minLat: grid.minLat + Math.min(range.lat[0], latCells) * deltaLatitude,
    maxLat: grid.minLat + Math.min(range.lat[1], latCells) * deltaLatitude,
    minLng: grid.minLng + Math.min(range.lng[0], lngCells) * deltaLongitude,
    maxLng: grid.minLng + Math.min(range.lng[1], lngCells) * deltaLongitude,
  };
}

/** 複数のセルをまとめて 1 回の取得として応答する fetcher */
function createMockBatchFetcher(
  timing: MockFetchTiming,
  data: App.OSMData,
  boundary: Boundary,
): Fetcher<Boundary[], App.OSMData> {
  const cells = new Map(
    splitOSMData(divideBoundary(boundary), [data]).map(([cell, chunk]) => [boundaryCacheKey(cell), chunk]),
  );
  return {
    async fetch(queries) {
      const wait = sleep(timing.fixedWaitMs);
      const retval = mergeOSMData(
        { elements: [] },
        queries.map((query) => cells.get(boundaryCacheKey(query)) ?? { elements: [] }),
      );
      await wait;
      await sleep(mockTransferTimeMs(JSON.stringify(retval).length, timing.lineSpeedBps));
      return retval;
    },
  };
}

const flattenChunks = (chunks: App.OSMData[]): App.OSMData =>
  mergeOSMData({ elements: [] }, chunks);

const mergeChunks = (cached: App.OSMData[], fetched: App.OSMData[] | null): App.OSMData =>
  flattenChunks([...cached, ...(fetched ?? [])]);

const toBboxFetcher = (cellsFetcher: Fetcher<Boundary[], App.OSMData>): OsmDataFetcher =>
  mapFetcher(
    cellsFetcher,
    (query: Boundary) => divideBoundary(query),
    (query: Boundary, data: App.OSMData) => trimOSMData(data, query),
  );

function osmCacheScenario(
  name: string,
  description: string,
  fetcher: OsmDataFetcher,
  queries: SearchQuery[],
): Scenario {
  return {
    name,
    description,
    async run(context): Promise<ScenarioResult> {
      const measured = await runContextIterations(context, async (ctx) => {
        const pending: Promise<unknown>[] = [];
        for (const [index, query] of queries.entries()) {
          if (index > 0) await sleep(REQUEST_INTERVAL_MS);
          pending.push(ctx.measureAsync(query.name, () => fetcher.fetch(query.boundary)));
        }
        await Promise.all(pending);
      });
      const stages = summarizeContexts(measured);
      return {
        scenario: name,
        stages,
        total: Object.values(stages).reduce((sum, s) => sum + s.median, 0),
        timing: summarizeTimingTotals(measured),
        info: { queries: queries.length },
      };
    },
  };
}

const fixture = loadFixture();
const boundary = fixtureBoundary();
const queries: SearchQuery[] = SEARCH_RANGES.map((range) => ({
  name: `lat${range.lat[0]}-${range.lat[1]}_lng${range.lng[0]}-${range.lng[1]}`,
  boundary: rangeBoundary(range, boundary),
}));

const extCells = createMockBatchFetcher(EXT_TIMING, fixture, boundary);
const selfCells = createMockBatchFetcher(SELF_TIMING, fixture, boundary);
const dedupedExtCells = ongoingDedupedFetcher(extCells, (x, y) => y ? [...x, y] : x, boundaryCacheKey);
const dedupedSelfCells = ongoingDedupedFetcher(selfCells, (x, y) => y ? [...x, y] : x, boundaryCacheKey);
const newTableCache = () => new TableCache<Boundary, App.OSMData>(TABLE_CACHE_CELLS, boundaryCacheKey);
const newDelayedTableCache = () =>
  delayedCache(new TableCache<Boundary, App.OSMData>(DELAYED_CACHE_CELLS, boundaryCacheKey), DELAYED_CACHE_MS);

// self 担当領域はセル範囲 lat 1-4, lng 0-4 (フィクスチャの端で丸める)
const selfCoverage: Boundary = {
  minLat: boundary.minLat + deltaLatitude,
  maxLat: Math.min(boundary.minLat + 4 * deltaLatitude, boundary.maxLat),
  minLng: boundary.minLng,
  maxLng: Math.min(boundary.minLng + 4 * deltaLongitude, boundary.maxLng),
};

const newExtCachedCells = () =>
  cachedArrayFetcher([newTableCache(), newDelayedTableCache()], dedupedExtCells, mergeChunks, splitOSMData);
const newSelfCachedCells = () =>
  cachedArrayFetcher([newTableCache(), newDelayedTableCache()], dedupedSelfCells, mergeChunks, splitOSMData);
const mergedSwitch = (_cells: Boundary[], x: App.OSMData, y: App.OSMData) => mergeOSMData(x, [y]);

export const osmCacheScenarios: Scenario[] = [
  osmCacheScenario("ext", "外部 fetcher のみで 3 領域を取得する", toBboxFetcher(extCells), queries),
  osmCacheScenario(
    "ext-dedup",
    "外部 fetcher に in-flight 重複排除を加える",
    toBboxFetcher(mapFetcher(
      dedupedExtCells,
      (cells: Boundary[]) => cells,
      (_cells: Boundary[], chunks: App.OSMData[]) => flattenChunks(chunks),
    )),
    queries,
  ),
  osmCacheScenario(
    "ext-dedup-table",
    "外部 fetcher に重複排除とサイズ 4 のメモリキャッシュを加える",
    toBboxFetcher(cachedArrayFetcher([newTableCache()], dedupedExtCells, mergeChunks, splitOSMData)),
    queries,
  ),
  osmCacheScenario(
    "ext-dedup-table-delayed",
    "外部 fetcher に遅延付きサイズ 16 のメモリキャッシュを加える",
    toBboxFetcher(newExtCachedCells()),
    queries,
  ),
  osmCacheScenario(
    "ext-dedup-table-delayed-switch",
    "自前 fetcher とキャッシュ付き外部 fetcher を switchFetcher で統合する",
    toBboxFetcher(switchFetcher(
      (cell: Boundary) => boundaryCovers(selfCoverage, cell),
      selfCells,
      newExtCachedCells(),
      mergedSwitch,
    )),
    queries,
  ),
  osmCacheScenario(
    "both-dedup-table-delayed",
    "調査: self 側にも重複排除とキャッシュを適用する",
    toBboxFetcher(switchFetcher(
      (cell: Boundary) => boundaryCovers(selfCoverage, cell),
      newSelfCachedCells(),
      newExtCachedCells(),
      mergedSwitch,
    )),
    queries,
  ),
];
