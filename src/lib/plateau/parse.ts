/**
 * PLATEAU (3D 都市モデル) の CityGML から、建物の足元の形と高さを取り出す
 *
 * 出典: 国土交通省 Project PLATEAU 3D 都市モデル (建築物モデル)
 *       https://www.mlit.go.jp/plateau/
 * @ref ./README.md
 */

/** 建物 1 棟 (BuildingPart がある建物は部分ごとに 1 件) */
export type PlateauBuilding = {
  /** 地上からの高さ [m] (不明なら null) */
  height: number | null;
  /** 足元の外周 [lng, lat, lng, lat, ...] (始点と終点は同じ点でもよい) */
  ring: number[];
};

/** 3 次メッシュ 1 枚分の建物 */
export type PlateauMeshData = {
  /** PLATEAU の建築物モデルが整備されているメッシュか */
  covered: boolean;
  buildings: PlateauBuilding[];
};

/** 階数から高さを推定するときの 1 階あたりの高さ [m] (仮の値) */
export const STOREY_HEIGHT_M = 3;
/** 座標を丸める桁 (1e-7° ≒ 1cm。キャッシュの JSON を小さくする) */
const COORD_SCALE = 1e7;

/** CityGML API (datacatalog/citygml) の応答のうち、ここで使う部分 */
type CatalogResponse = {
  cities?: {
    cityCode?: string;
    year?: number;
    files?: { bldg?: { code?: string; url?: string }[] };
  }[];
};

/**
 * CityGML API の応答から、メッシュの建築物モデルの GML ファイルの URL を選ぶ
 * 同じ市区町村の整備年度が複数あるときは新しい年度だけを使う
 *
 * @param catalog `GET /datacatalog/citygml/m:{mesh}?types=bldg` の応答
 * @param mesh 3 次メッシュコード (8 桁)
 */
export function selectBuildingFileUrls(catalog: unknown, mesh: string): string[] {
  const cities = (catalog as CatalogResponse)?.cities ?? [];
  const latestByCity = new Map<string, NonNullable<CatalogResponse["cities"]>[number]>();
  for (const city of cities) {
    const key = city.cityCode ?? "";
    const current = latestByCity.get(key);
    if (!current || (city.year ?? 0) > (current.year ?? 0)) latestByCity.set(key, city);
  }

  const urls = new Set<string>();
  for (const city of latestByCity.values()) {
    for (const file of city.files?.bldg ?? []) {
      if (!file.url || !file.code) continue;
      // 同じメッシュか、メッシュを含む粗いメッシュ・メッシュに含まれる細かいメッシュのファイルを使う
      if (file.code.startsWith(mesh) || mesh.startsWith(file.code)) urls.add(file.url);
    }
  }
  return [...urls];
}

/**
 * CityGML (建築物モデル) の文字列から建物を取り出す
 *
 * 足元の形は lod0 (FootPrint / RoofEdge) → lod1Solid の最も低い面 → lod2 の GroundSurface の順に探す。
 * 高さは measuredHeight → lod1Solid の高さの幅 → 地上階数 × STOREY_HEIGHT_M の順に探す。
 */
export function parseCityGmlBuildings(gml: string): PlateauBuilding[] {
  const result: PlateauBuilding[] = [];
  for (const block of gml.match(/<bldg:Building[\s>][\s\S]*?<\/bldg:Building>/g) ?? []) {
    const parts = block.match(/<bldg:BuildingPart[\s>][\s\S]*?<\/bldg:BuildingPart>/g);
    if (!parts) {
      const building = parseOne(block, null);
      if (building) result.push(building);
      continue;
    }
    // 部分ごとに形を持つ建物は、部分の外側にある建物全体の高さを既定値にする
    let outer = block;
    for (const part of parts) outer = outer.replace(part, "");
    const parentHeight = readHeight(outer);
    for (const part of parts) {
      const building = parseOne(part, parentHeight);
      if (building) result.push(building);
    }
  }
  return result;
}

function parseOne(xml: string, fallbackHeight: number | null): PlateauBuilding | null {
  const ring = readFootprint(xml);
  if (!ring) return null;
  return { height: readHeight(xml) ?? fallbackHeight, ring };
}

function readHeight(xml: string): number | null {
  // PLATEAU は不明な値を -9999 で表すことがある
  const measured = Number(/<bldg:measuredHeight[^>]*>([^<]+)</.exec(xml)?.[1]);
  if (Number.isFinite(measured) && measured > 0) return measured;

  const solid = readSection(xml, "bldg:lod1Solid");
  if (solid) {
    const zs = readPosLists(solid).flatMap((p) => p.zs);
    if (zs.length > 0) {
      const range = Math.max(...zs) - Math.min(...zs);
      if (range > 0) return range;
    }
  }

  const storeys = Number(/<bldg:storeysAboveGround>([^<]+)</.exec(xml)?.[1]);
  if (Number.isFinite(storeys) && storeys > 0) return storeys * STOREY_HEIGHT_M;
  return null;
}

function readFootprint(xml: string): number[] | null {
  for (const tag of ["bldg:lod0FootPrint", "bldg:lod0RoofEdge"]) {
    const section = readSection(xml, tag);
    const first = section ? readPosLists(section)[0] : undefined;
    if (first && first.ring.length >= 6) return first.ring;
  }

  const solid = readSection(xml, "bldg:lod1Solid");
  if (solid) {
    // 立体の面のうち平均の高さが最も低いもの (底面) を足元とする
    let best: { ring: number[]; meanZ: number } | null = null;
    for (const p of readPosLists(solid)) {
      if (p.ring.length < 6) continue;
      const meanZ = p.zs.reduce((a, b) => a + b, 0) / p.zs.length;
      if (!best || meanZ < best.meanZ) best = { ring: p.ring, meanZ };
    }
    if (best) return best.ring;
  }

  const ground = readSection(xml, "bldg:GroundSurface");
  const first = ground ? readPosLists(ground)[0] : undefined;
  if (first && first.ring.length >= 6) return first.ring;
  return null;
}

/** 最初の <tag>...</tag> の中身 */
function readSection(xml: string, tag: string): string | null {
  const begin = xml.indexOf(`<${tag}`);
  if (begin < 0) return null;
  const end = xml.indexOf(`</${tag}>`, begin);
  return end < 0 ? null : xml.slice(begin, end);
}

/** gml:posList (緯度 経度 高さ の 3 つ組の並び。EPSG:6697) を平面の外周と高さの列に直す */
function readPosLists(xml: string): { ring: number[]; zs: number[] }[] {
  const result: { ring: number[]; zs: number[] }[] = [];
  for (const matched of xml.matchAll(/<gml:posList[^>]*>([^<]*)<\/gml:posList>/g)) {
    const values = matched[1].trim().split(/\s+/).map(Number);
    const ring: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i + 2 < values.length; i += 3) {
      const [lat, lng, z] = [values[i], values[i + 1], values[i + 2]];
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      ring.push(Math.round(lng * COORD_SCALE) / COORD_SCALE, Math.round(lat * COORD_SCALE) / COORD_SCALE);
      if (Number.isFinite(z)) zs.push(z);
    }
    result.push({ ring, zs });
  }
  return result;
}

export function validatePlateauMesh(data: unknown): data is PlateauMeshData {
  if (typeof data !== "object" || data === null) return false;
  const d = data as Record<string, unknown>;
  return typeof d.covered === "boolean" && Array.isArray(d.buildings);
}
