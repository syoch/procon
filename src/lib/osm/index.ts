import {
  cachedArrayFetcher,
  mapFetcher,
  ongoingDedupedFetcher,
  switchFetcher,
  type CacheManager,
  type Fetcher,
} from "$lib/utils/cache";

import { getOsmFsCache, getOsmTableCache } from "./cache";
import { boundaryCacheKey, divideBoundary, type Boundary } from "./boundary";
import { isSelfHostedBoundary, selfHostedConfig } from "./endpoint-routing";
import { MAX_OSM_CELLS, OSMCellLimitError } from "./limits";
import { mergeOSMData, splitOSMData, trimOSMData } from "./osm-data";
import { getOverpassEndpoint, osmFetcher } from "./osm-fetcher";

export { MAX_OSM_CELLS, OSMCellLimitError } from "./limits";

/** bbox を 1 回で取得する探索側の fetcher */
export type OsmDataFetcher = Fetcher<Boundary, App.OSMData>;

export type OsmDataFetcherOptions = {
  /** 自前 Overpass の endpoint。null なら全セルを外部へ送る */
  selfEndpoint: string | null;
  /** 外部ミラーの endpoint */
  externalEndpoint: string;
  /** self / 外部セルで共有するキャッシュ。参照順に並べる */
  caches: CacheManager<Boundary, App.OSMData>[];
  /** fetcher の生成。テストやベンチで取得を差し替える */
  createFetcher?: (endpoint: string, maxCellLimit: number | null) => Fetcher<Boundary[], App.OSMData>;
  /** 外部ミラーへ送るセルの上限 */
  maxCells?: number;
  /** 自前へ送るセルの上限。null なら上限を掛けない */
  selfMaxCells?: number | null;
};

/**
 * OSM 取得の経路を組み立てる。
 *
 * 自前カバレッジ内のセルは自前から、それ以外のセルは外部ミラーから取得する。
 * 両方とも in-flight 共有とキャッシュを経由する。
 * 最後に bbox へ trim して、セル単位の余分なデータを探索側へ渡さない。
 */
export function createOsmDataFetcher(options: OsmDataFetcherOptions): OsmDataFetcher {
  const createFetcher = options.createFetcher ?? osmFetcher;
  const maxCells = options.maxCells ?? MAX_OSM_CELLS;

  const externalFetcher = createFetcher(options.externalEndpoint, maxCells);
  // selfEndpoint が無いときは switchFetcher を挟まず外部 fetcher 単体にする
  const routedFetcher = options.selfEndpoint
    ? switchFetcher(
      (query: Boundary) => isSelfHostedBoundary(query),
      createFetcher(options.selfEndpoint, options.selfMaxCells ?? null),
      externalFetcher,
      (_queries: Boundary[], x: App.OSMData, y: App.OSMData) => mergeOSMData(x, [y]),
    )
    : externalFetcher;

  const cellsFetcher = cachedArrayFetcher(
    options.caches,
    ongoingDedupedFetcher(
      routedFetcher,
      (x, y) => y ? [...x, y] : x,
      boundaryCacheKey,
    ),
    (x: App.OSMData[], y: App.OSMData[] | null) =>
      mergeOSMData({ elements: [] }, [...x, ...(y ?? [])]),
    splitOSMData,
  );

  return mapFetcher(
    cellsFetcher,
    (query: Boundary) => divideBoundary(query),
    (query: Boundary, data: App.OSMData) => trimOSMData(data, query),
  );
}

let defaultFetcher: OsmDataFetcher | undefined;

/** 本番で使う fetcher。endpoint とキャッシュは最初の呼び出しで解決する */
export function getOsmDataFetcher(): OsmDataFetcher {
  if (defaultFetcher === undefined) {
    const config = selfHostedConfig();
    defaultFetcher = createOsmDataFetcher({
      selfEndpoint: config?.endpoint ?? null,
      externalEndpoint: getOverpassEndpoint(),
      caches: [getOsmTableCache(), getOsmFsCache()],
    });
  }
  return defaultFetcher;
}
