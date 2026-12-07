import { join } from "path";
import { mkdir, readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { env } from "$env/dynamic/private";
import type { PlateauMeshData } from "./parse";
import type { PlateauCacheManager } from ".";

/** OSM のキャッシュと同じディレクトリの下の plateau/ に保存する */
function getCacheDir(): string {
  const cacheDir = env.OSM_CACHE_DIR;
  if (!cacheDir) {
    throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
  }
  return join(cacheDir, "plateau");
}

/** 読み込んだメッシュをメモリにも持っておく (探索のたびにファイルを読み直さないため) */
const memoryCache = new Map<string, PlateauMeshData>();
/**
 * メモリに持つメッシュ数の上限 (仮の値)。超えたら最も長く使われていないメッシュから捨てる (ファイルのキャッシュは残る)
 * 探索 1 回の最大メッシュ数 (MAX_PLATEAU_MESHES) の 2 倍とした
 */
const MAX_MEMORY_MESHES = 256;

function rememberMesh(mesh: string, data: PlateauMeshData) {
  memoryCache.delete(mesh);
  memoryCache.set(mesh, data);
  while (memoryCache.size > MAX_MEMORY_MESHES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
}

function encodeFilename(mesh: string) {
  return `${mesh}.json`;
}

async function saveCache(mesh: string, data: PlateauMeshData) {
  const dir = getCacheDir();
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(join(dir, encodeFilename(mesh)), JSON.stringify(data));
  rememberMesh(mesh, data);
}

async function readCache(mesh: string): Promise<PlateauMeshData | null> {
  const inMemory = memoryCache.get(mesh);
  if (inMemory) {
    rememberMesh(mesh, inMemory);
    return inMemory;
  }
  try {
    const content = (await readFile(join(getCacheDir(), encodeFilename(mesh)))).toString();
    const data: PlateauMeshData = JSON.parse(content);
    rememberMesh(mesh, data);
    return data;
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") {
      return null;
    }
    if (e instanceof SyntaxError) {
      console.warn(`PLATEAU キャッシュが壊れているため再取得します: ${encodeFilename(mesh)}`, e);
      return null;
    }
    throw e;
  }
}

export const plateauCacheManager: PlateauCacheManager = {
  saveCache,
  readCache,
};