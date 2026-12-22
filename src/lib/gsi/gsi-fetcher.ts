import { gunzipSync } from "node:zlib";
import { env } from "$env/dynamic/private";
import type { DataFetcher } from "$lib/utils/cache";
import { GSI_TILE_ZOOM, type GsiTile } from ".";
import { parseGsiRoadTile, type GsiRoadSegment } from "./parse";

/** 国土地理院 地理院地図Vector (提供実験) のタイルの URL (環境変数 GSI_ROAD_TILE_URL で差し替え可能。pbf 形式のタイルに限る) */
const DEFAULT_TILE_URL = "https://cyberjapandata.gsi.go.jp/xyz/experimental_bvmap/{z}/{x}/{y}.pbf";
/**
 * タイル 1 枚の取得のタイムアウト [ms] (仮の値)
 * 国土地理院側が応答を保持したときも探索全体は止まらない。
 * 実測では 1 枚 100ms 程度。
 */
const FETCH_TIMEOUT_MS = 10_000;

/** gzip の先頭 2 バイト */
const isGzip = (buf: Uint8Array) => buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;

/** 生の pbf を取得する。道路が無い地域 (海上など) のタイルは null を返す */
async function fetchGsiRoadTilePbf(tile: GsiTile): Promise<Uint8Array | null> {
  const url = (env.GSI_ROAD_TILE_URL || DEFAULT_TILE_URL)
    .replace("{z}", String(GSI_TILE_ZOOM))
    .replace("{x}", String(tile.x))
    .replace("{y}", String(tile.y));

  const res = await fetch(url, {
    headers: { "User-Agent": "NITNC-widenavi/1.0 (+https://github.com/syoch/procon)" },
    // 本文 (res.arrayBuffer()) の受信にもこのタイムアウトが効く
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`国土地理院タイル取得エラー: ${res.status} ${res.statusText}`);
  }
  const body = new Uint8Array(await res.arrayBuffer());
  // Content-Encoding が付かずに gzip のまま届いた場合は、ここで展開する
  return isGzip(body) ? new Uint8Array(gunzipSync(body)) : body;
}

export const fetchGsiRoadTile: DataFetcher<GsiTile, GsiRoadSegment[]> = {
  async fetch(tile) {
    const pbf = await fetchGsiRoadTilePbf(tile);
    // 道路が無いタイルは空の区間列として扱う
    return pbf === null ? [] : parseGsiRoadTile(pbf, tile, GSI_TILE_ZOOM);
  },
  async instantFetch() {
    // 生 fetcher はキャッシュを持たない
    return null;
  },
};
