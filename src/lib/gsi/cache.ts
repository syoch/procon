import { join } from "path";
import { env } from "$env/dynamic/private";
import { TableCache } from "$lib/utils/cache";
import { FSCacheManager } from "$lib/utils/cache/fsCacheManager";

import { GSI_TILE_ZOOM, tileKey, type GsiTile } from ".";
import { validateGsiRoadTile, type GsiRoadSegment } from "./parse";

/** メモリキャッシュに残すタイル数 (探索時の上限 MAX_GSI_TILES の 2 倍) */
const MEMORY_TILES = 2048;

function getGsiCacheDir(): string {
    const cacheDir = env.OSM_CACHE_DIR;
    if (!cacheDir) {
        throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
    }
    // 旧データ (道路中心線 experimental_rdcl) のキャッシュ (gsi/) と混ざらないよう、地理院地図Vector は別の場所に置く
    return join(cacheDir, "gsi-bvmap");
}

function encodeFilename(tile: GsiTile): string {
    return `${GSI_TILE_ZOOM}-${tile.x}-${tile.y}.json`;
}

function decodeFilename(fileName: string): GsiTile | null {
    if (!fileName.endsWith(".json")) {
        return null;
    }
    const parts = fileName.slice(0, -5).split("-");
    if (parts.length !== 3 || !parts.every((part) => /^\d+$/.test(part))) {
        return null;
    }
    const [zoom, x, y] = parts.map(Number);
    if (zoom !== GSI_TILE_ZOOM || Number.isNaN(x) || Number.isNaN(y)) {
        return null;
    }
    return { x, y };
}

let tableCache: TableCache<GsiTile, GsiRoadSegment[]> | undefined;

/** GSI のメモリキャッシュ */
export function getGsiTableCache(): TableCache<GsiTile, GsiRoadSegment[]> {
    tableCache ??= new TableCache<GsiTile, GsiRoadSegment[]>(MEMORY_TILES, tileKey);
    return tableCache;
}

let fsCache: FSCacheManager<GsiTile, GsiRoadSegment[]> | undefined;

/** GSI のファイルキャッシュ。最初の呼び出しで環境変数を読む */
export function getGsiFsCache(): FSCacheManager<GsiTile, GsiRoadSegment[]> {
    fsCache ??= new FSCacheManager<GsiTile, GsiRoadSegment[]>(
        getGsiCacheDir,
        encodeFilename,
        decodeFilename,
        validateGsiRoadTile,
    );
    return fsCache;
}
