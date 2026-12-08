import { env } from "$env/dynamic/private";
import type { DataFetcher } from "$lib/utils/cache";
import { buildMeshData } from ".";
import { selectBuildingFileUrls, type PlateauMeshData } from "./parse";

/**
 * PLATEAU CityGML API の URL ({mesh} に 3 次メッシュコードが入る。環境変数 PLATEAU_CITYGML_API_URL で差し替え可能)
 * @ref https://docs.plateauview.mlit.go.jp/api/rest/operations/datacatalogcitygmlconditions/
 */
const DEFAULT_CATALOG_URL = "https://api.plateauview.mlit.go.jp/datacatalog/citygml/m:{mesh}?types=bldg";
/** 一覧 (CityGML API) の取得のタイムアウト [ms] (仮の値) */
const CATALOG_TIMEOUT_MS = 10_000;
/**
 * GML ファイル 1 つの取得のタイムアウト [ms] (仮の値)
 * 建物の多いメッシュでは 1 ファイル数十 MB になるため、国土地理院のタイルより長くしている
 */
const GML_TIMEOUT_MS = 60_000;
const USER_AGENT = "NITNC-widenavi/1.0 (+https://github.com/syoch/procon)";

/** PLATEAU を使うか (環境変数 PLATEAU_ENABLED=0 で使わない) */
export function isPlateauEnabled(): boolean {
  return env.PLATEAU_ENABLED !== "0";
}

/**
 * メッシュ 1 枚の CityGML を取得する
 * PLATEAU の建築物モデルが無いメッシュでは null、あれば GML ファイルの中身の一覧を返す
 */
export const fetchPlateauMesh: DataFetcher<string, PlateauMeshData> = {
  fetch: async function (mesh) {
    const catalogUrl = (env.PLATEAU_CITYGML_API_URL || DEFAULT_CATALOG_URL).replace("{mesh}", mesh);
    const res = await fetch(catalogUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
    // 整備範囲外のメッシュ
    if (res.status === 404) {
      return buildMeshData(mesh, null);
    }
    if (!res.ok) {
      throw new Error(`PLATEAU CityGML API エラー: ${res.status} ${res.statusText}`);
    }

    const urls = selectBuildingFileUrls(await res.json(), mesh);
    if (urls.length === 0) {
      return buildMeshData(mesh, null);
    }

    const gmls: string[] = [];
    for (const url of urls) {
      const gmlRes = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(GML_TIMEOUT_MS),
      });
      if (!gmlRes.ok) {
        throw new Error(`PLATEAU CityGML 取得エラー: ${gmlRes.status} ${gmlRes.statusText} (${url})`);
      }
      gmls.push(await gmlRes.text());
    }
    return buildMeshData(mesh, gmls);
  },

  async instantFetch(query) {
    // instanceFetch(q) はキャッシュから取得するための関数
    // fetchPlateauMesh はキャッシュを持たないので、instantFetch() は常に null を返す
    return null;
  },
}