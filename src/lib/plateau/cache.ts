import { join } from "path";
import { env } from "$env/dynamic/private";
import { TableCache } from "$lib/utils/cache";
import { FSCacheManager } from "$lib/utils/cache/fsCacheManager";

import { validatePlateauMesh, type PlateauMeshData } from "./parse";

/** メモリキャッシュに残すメッシュ数 (探索時の上限 MAX_PLATEAU_MESHES の 2 倍) */
const MEMORY_MESHES = 256;

function getPlateauCacheDir(): string {
    const cacheDir = env.OSM_CACHE_DIR;
    if (!cacheDir) {
        throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
    }
    return join(cacheDir, "plateau");
}

function encodeFilename(mesh: string): string {
    return `${mesh}.json`;
}

function decodeFilename(fileName: string): string | null {
    if (!fileName.endsWith(".json")) {
        return null;
    }
    const mesh = fileName.slice(0, -5);
    return /^\d+$/.test(mesh) ? mesh : null;
}

let tableCache: TableCache<string, PlateauMeshData> | undefined;

/** PLATEAU のメモリキャッシュ */
export function getPlateauTableCache(): TableCache<string, PlateauMeshData> {
    tableCache ??= new TableCache<string, PlateauMeshData>(MEMORY_MESHES, (mesh) => mesh);
    return tableCache;
}

let fsCache: FSCacheManager<string, PlateauMeshData> | undefined;

/** PLATEAU のファイルキャッシュ。最初の呼び出しで環境変数を読む */
export function getPlateauFsCache(): FSCacheManager<string, PlateauMeshData> {
    fsCache ??= new FSCacheManager<string, PlateauMeshData>(
        getPlateauCacheDir,
        encodeFilename,
        decodeFilename,
        validatePlateauMesh,
    );
    return fsCache;
}
