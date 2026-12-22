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

/**
 * キャッシュファイルの形式の版。保存する中身を変えたら上げる (古い版のファイルは読まずに取り直す)
 * - 1: ファイル名に版が無い形式。ノードはタグなし (out skel)
 * - 2: ノードをタグ付き (out body) で保存する。信号・一時停止を読むため (traffic_control.ts)
 */
export const OSM_CACHE_VERSION = 2;

function encodeFilename(bound: Boundary) {
    return `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
}

/**
 * `split("-")` では西経・南緯で壊れるので正規表現で切り出す。一時ファイルは一致しない。
 * 版が今の OSM_CACHE_VERSION と違うファイル (版の無い古い形式も含む) は null (読まない)
 */
function decodeFilename(fileName: string): Boundary | null {
    const matched = /^v(\d+)-(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\.json$/.exec(fileName);
    if (matched === null || Number(matched[1]) !== OSM_CACHE_VERSION) {
        return null;
    }
    const bound = {
        minLat: Number(matched[2]),
        minLng: Number(matched[3]),
        maxLat: Number(matched[4]),
        maxLng: Number(matched[5]),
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
