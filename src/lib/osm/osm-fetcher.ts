import { type Boundary, simplifyBoundaries } from "./boundary";
import { env } from "$env/dynamic/private";
import { MAX_OSM_CELLS, OSMCellLimitError } from "./limits";
import type { Fetcher } from "$lib/utils/cache";

/** 取得が返らないときの待ち時間 [ms] */
const FETCH_TIMEOUT_MS = 60_000;

/** キャッシュ更新のように fetcher を要しない呼び出しで使う型 */
export type OSMFetcher = (boundaries: Boundary[]) => Promise<App.OSMData>;

/**
 * 外部ミラー。カバレッジの外のセルはここへ送る。
 * `OSM_SELF_HOSTED_ENDPOINT` が未設定でも、これまでどおりここだけを使う。
 */
export function getOverpassEndpoint(): string {
  const endpoint = env.OVERPASS_ENDPOINT;
  if (!endpoint) {
    throw new Error("OVERPASS_ENDPOINT 環境変数が設定されていません");
  }
  return endpoint;
}

function buildQuery(boundaries: Boundary[]): string {
  let queryRequireSet = "";
  for (const boundary of boundaries) {
    // 生に近いデータのキャッシュを取りたいので、最低限のフィルタで取得する
    // way のノードもタグ付き (out body) で取る。信号 (highway=traffic_signals) や一時停止 (highway=stop) を読むため
    queryRequireSet += `way["highway"](${boundary.minLat},${boundary.minLng},${boundary.maxLat},${boundary.maxLng});`;
  }
  return `
  [out:json][timeout:30];
  (
    ${queryRequireSet}
    );
    out body;
    >;
    out body qt;
    `;
}

/**
 * endpoint 1 つに担当するセルをまとめて投げる取得。
 *
 * - 空のセル集合は取得せずに空の OSMData を返す
 * - 上限を超えるセルは取得前に throw する
 * - セルの矩形は simplifyBoundaries でまとめてからクエリに載せる
 * - キャッシュは持たない
 */
export function osmFetcher(endpoint: string, maxCellLimit: number | null): Fetcher<Boundary[], App.OSMData> {
  async function fetchCells(boundaries: Boundary[]): Promise<App.OSMData> {
    if (boundaries.length === 0) {
      return { elements: [] };
    }
    if (maxCellLimit !== null && boundaries.length > maxCellLimit) {
      throw new OSMCellLimitError(boundaries.length, maxCellLimit);
    }

    const query = buildQuery(simplifyBoundaries(boundaries));
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "NITNC-widenavi/1.0 (+https://github.com/syoch/procon)"
      },
      body: "data=" + encodeURIComponent(query),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      console.error(`Overpass API エラー: ${res.status} ${res.statusText} (${endpoint})`);
      res.text().then(text => console.error(`レスポンス: ${text}`));
      console.error(`クエリ: ${query}`);
      throw new Error(`Overpass API エラー: ${res.status} ${res.statusText}`);
    }

    const data = await res.json();

    /**
     * Overpass はエラーを HTTP status で伝えず、`remark` として返す (status は 200 のまま)。
     * `out body` で way が写出された後に `>` や 2 つ目の `out` が timeout/OOM になると、
     * 要素が一部だけ入ったまま `remark` が付く。欠けたデータをキャッシュしないため throw する。
     */
    if (typeof data.remark === "string") {
      console.error(`Overpass API エラー (remark): ${data.remark} (${endpoint})`);
      console.error(`クエリ: ${query}`);
      throw new Error(`Overpass API エラー: ${data.remark}`);
    }

    return data;
  }

  return { fetch: fetchCells };
}

/** キャッシュ更新が使う外部ミラーの取得。endpoint は呼び出し時に読む */
export const overpassFetcher: OSMFetcher = (boundaries) =>
  osmFetcher(getOverpassEndpoint(), MAX_OSM_CELLS).fetch(boundaries);
