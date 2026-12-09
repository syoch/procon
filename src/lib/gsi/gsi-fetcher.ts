import { env } from "$env/dynamic/private";
import type { DataFetcher } from "$lib/utils/cache";
import { GSI_TILE_ZOOM, type GsiTile } from ".";
import { parseGsiRoadTile, type GsiRoadSegment } from "./parse";

/** 国土地理院 道路中心線タイルの URL (環境変数 GSI_ROAD_TILE_URL で差し替え可能) */
const DEFAULT_TILE_URL = "https://cyberjapandata.gsi.go.jp/xyz/experimental_rdcl/{z}/{x}/{y}.geojson";
/**
 * タイル 1 枚の取得のタイムアウト [ms] (仮の値)
 * 国土地理院側が応答を保持したときも探索全体は止まらない。
 * 実測では 1 枚 100ms 程度。
 */
const FETCH_TIMEOUT_MS = 10_000;

/** 生の GeoJSON を取得する。道路が無い地域 (海上など) のタイルは null を返す */
async function fetchGsiRoadTileJson(tile: GsiTile): Promise<unknown | null> {
  const url = (env.GSI_ROAD_TILE_URL || DEFAULT_TILE_URL)
    .replace("{z}", String(GSI_TILE_ZOOM))
    .replace("{x}", String(tile.x))
    .replace("{y}", String(tile.y));

  const res = await fetch(url, {
    headers: { "User-Agent": "NITNC-widenavi/1.0 (+https://github.com/syoch/procon)" },
    // 本文 (res.json()) の受信にもこのタイムアウトが効く
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`国土地理院タイル取得エラー: ${res.status} ${res.statusText}`);
  }
  return await res.json();
}

export const fetchGsiRoadTile: DataFetcher<GsiTile, GsiRoadSegment[]> = {
  async fetch(tile) {
    const geojson = await fetchGsiRoadTileJson(tile);
    // 道路が無いタイルは空の区間列として扱う
    return geojson === null ? [] : parseGsiRoadTile(geojson);
  },
  async instantFetch() {
    // 生 fetcher はキャッシュを持たない
    return null;
  },
};
