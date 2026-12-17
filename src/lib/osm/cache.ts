import { env } from "$env/dynamic/private";
import { TableCache } from "$lib/utils/cache";
import { FSCacheManager } from "$lib/utils/cache/fsCacheManager";

import { boundaryCacheKey, type Boundary } from "./boundary";
import { isOSMData } from "./osm-data";

/** メモリキャッシュに残すセル数 */
const MEMORY_CELLS = 1024;

function getCacheDir(): string {
    const cacheDir = env.OSM_CACHE_DIR;
    if (!cacheDir) {
        throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
    }
    return cacheDir;
}

function encodeFilename(bound: Boundary) {
    return `${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
}

/** `split("-")` では西経・南緯で壊れるので正規表現で切り出す。一時ファイルは一致しない */
function decodeFilename(fileName: string): Boundary | null {
    const matched = /^(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\.json$/.exec(fileName);
    if (!matched) {
        return null;
    }
    const bound = {
        minLat: Number(matched[1]),
        minLng: Number(matched[2]),
        maxLat: Number(matched[3]),
        maxLng: Number(matched[4]),
    };
    // 往復検証。数値の解釈が違えば復元できない
    if (![bound.minLat, bound.minLng, bound.maxLat, bound.maxLng].every(Number.isFinite)) {
        return null;
    }
    return encodeFilename(bound) === fileName ? bound : null;
}

let tableCache: TableCache<Boundary, App.OSMData> | undefined;

/** OSM のメモリキャッシュ */
export function getOsmTableCache(): TableCache<Boundary, App.OSMData> {
    tableCache ??= new TableCache<Boundary, App.OSMData>(MEMORY_CELLS, boundaryCacheKey);
    return tableCache;
}

let fsCache: FSCacheManager<Boundary, App.OSMData> | undefined;

/** OSM のファイルキャッシュ。最初の呼び出しで環境変数を読む */
export function getOsmFsCache(): FSCacheManager<Boundary, App.OSMData> {
    fsCache ??= new FSCacheManager<Boundary, App.OSMData>(
        getCacheDir,
        encodeFilename,
        decodeFilename,
        isOSMData,
    );
    return fsCache;
}
