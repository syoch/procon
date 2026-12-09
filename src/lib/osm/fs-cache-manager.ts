import type { Boundary } from "./boundary";
import { env } from "$env/dynamic/private";
import { isOSMData } from "./osm-data";
import { FSCacheManager } from "$lib/utils/cache/fsCacheManager";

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

/**
 * `split("-")` では西経・南緯で壊れるので正規表現で切り出す。
 * 数値 4 個で終わらないので一時ファイルは一致しない。
 */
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

export const getCacheManager: (() => FSCacheManager<Boundary, App.OSMData>) & {
    instance?: FSCacheManager<Boundary, App.OSMData>
} = () => {
    if (!getCacheManager.instance) {
        getCacheManager.instance = new FSCacheManager<Boundary, App.OSMData>(
            getCacheDir,
            encodeFilename,
            decodeFilename,
            isOSMData
        );
    }
    return getCacheManager.instance;
}
