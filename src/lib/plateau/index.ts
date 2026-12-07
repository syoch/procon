import type { Boundary } from "../osm/boundary";
import { parseCityGmlBuildings, type PlateauBuilding, type PlateauMeshData } from "./parse";

/**
 * 地図を切り出す高さ [m] (視点の高さ)
 * この高さより高い建物だけを、見通しをさえぎる障害物として地図に載せる。
 * 既定値は乗用車の運転者の目の高さ (約 1.2m) とした (仮の値)。
 * 自転車 (約 1.5m)・大型トラック (約 2.5m) などに合わせるときは、ここを変えるか heightM を渡す
 */
export const VIEW_HEIGHT_M = 1.2;
/**
 * 高さが不明な建物を何 m とみなすか (仮の値)
 * 平屋 1 階分とし、VIEW_HEIGHT_M がこれより低ければ障害物として扱う
 */
export const UNKNOWN_BUILDING_HEIGHT_M = 3;
/** 同時に取得するメッシュ数の上限 (PLATEAU のサーバーに一度に大量のリクエストを送らないため) */
const MAX_CONCURRENT_FETCHES = 2;
/**
 * 1 回の探索で使うメッシュ数の上限 (仮の値)
 * 3 次メッシュは長岡付近で約 1.1km × 0.9km。経路の通るメッシュだけを使うので、直線 20km 程度の経路でも 60 枚前後に収まる
 */
export const MAX_PLATEAU_MESHES = 128;
/**
 * 1 回の探索で取得にかける時間の上限 [ms] (仮の値)
 * 超えたら残りのメッシュは取得せず、そのメッシュの交差点は建物を使わない視界スコアのままにする
 */
export const PLATEAU_FETCH_BUDGET_MS = 30_000;
/** 経路の上の点を取る間隔 [m] (3 次メッシュの 1 辺 (約 900m) より十分短くする) */
const PATH_SAMPLE_INTERVAL_M = 200;

/** 3 次メッシュの大きさ [度] (緯度 30 秒 × 経度 45 秒) */
const MESH_LAT_DEG = 1 / 120;
const MESH_LNG_DEG = 1 / 80;

/**
 * メッシュ 1 枚の CityGML を取得する
 * PLATEAU の建築物モデルが無いメッシュでは null、あれば GML ファイルの中身の一覧を返す
 */
export type PlateauMeshFetcher = (mesh: string) => Promise<string[] | null>;

export type PlateauCacheManager = {
  /** キャッシュ済みのメッシュ (未キャッシュなら null) */
  readCache: (mesh: string) => Promise<PlateauMeshData | null>;
  saveCache: (mesh: string, data: PlateauMeshData) => Promise<void>;
};

export type PlateauFetchOptions = {
  /** 地図を切り出す高さ [m] (既定 VIEW_HEIGHT_M) */
  heightM?: number;
  /** メッシュ数の上限 (既定 MAX_PLATEAU_MESHES) */
  maxMeshes?: number;
  /** 取得にかける時間の上限 [ms] (既定 PLATEAU_FETCH_BUDGET_MS) */
  budgetMs?: number;
};

/** 見通しをさえぎる障害物 (指定の高さで切った建物の断面) */
export type PlateauObstacle = {
  /** 外周 [lng, lat, ...] */
  ring: number[];
  height: number;
};

/** 指定の高さで切り出した地図 */
export type PlateauObstacleMap = {
  /** 切り出した高さ [m] */
  heightM: number;
  obstacles: PlateauObstacle[];
  /** 建築物モデルが整備されていて、取得できたメッシュ (この外では建物の有無が分からない) */
  coveredMeshes: Set<string>;
};

/** 緯度経度 → 3 次メッシュコード (8 桁) */
export function coordinateToMesh(lat: number, lng: number): string {
  const latM = lat * 1.5;
  const p = Math.floor(latM);
  const u = Math.floor(lng - 100);
  const latR1 = (latM - p) * 8;
  const lngR1 = (lng - 100 - u) * 8;
  const q = Math.floor(latR1);
  const v = Math.floor(lngR1);
  const r = Math.floor((latR1 - q) * 10);
  const w = Math.floor((lngR1 - v) * 10);
  return `${p}${u}${q}${v}${r}${w}`;
}

/** 3 次メッシュコード → メッシュの範囲 */
export function meshBoundary(mesh: string): Boundary {
  const p = Number(mesh.slice(0, 2)), u = Number(mesh.slice(2, 4));
  const q = Number(mesh[4]), v = Number(mesh[5]);
  const r = Number(mesh[6]), w = Number(mesh[7]);
  const minLat = p / 1.5 + q / 12 + r * MESH_LAT_DEG;
  const minLng = u + 100 + v / 8 + w * MESH_LNG_DEG;
  return { minLat, minLng, maxLat: minLat + MESH_LAT_DEG, maxLng: minLng + MESH_LNG_DEG };
}

/**
 * 経路 (座標の列) が通るメッシュと、その周り bufferMeshes 枚分のメッシュの一覧
 * @param bufferMeshes 周りに足すメッシュの枚数 (0 なら通るメッシュだけ)
 */
export function meshesAlongPath(coords: readonly App.Coordinate[], bufferMeshes = 0): string[] {
  const meshes = new Set<string>();
  const addAround = (c: App.Coordinate) => {
    const center = meshBoundary(coordinateToMesh(c.lat, c.lng));
    const lat = (center.minLat + center.maxLat) / 2, lng = (center.minLng + center.maxLng) / 2;
    for (let dy = -bufferMeshes; dy <= bufferMeshes; dy++) {
      for (let dx = -bufferMeshes; dx <= bufferMeshes; dx++) {
        // メッシュの中心をずらして隣のメッシュを求める (境界上の点でも隣を取り違えない)
        meshes.add(coordinateToMesh(lat + dy * MESH_LAT_DEG, lng + dx * MESH_LNG_DEG));
      }
    }
  };
  if (coords.length > 0) addAround(coords[0]);
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i], b = coords[i + 1];
    const steps = Math.max(1, Math.ceil(approxDistanceM(a, b) / PATH_SAMPLE_INTERVAL_M));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      addAround({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
    }
  }
  return [...meshes];
}

/** 2 点間のおおよその距離 [m] (正距円筒の近似) */
function approxDistanceM(a: App.Coordinate, b: App.Coordinate): number {
  const meanLat = ((a.lat + b.lat) / 2) * (Math.PI / 180);
  return Math.hypot((b.lng - a.lng) * 111320 * Math.cos(meanLat), (b.lat - a.lat) * 110574);
}

/** 外周の重心 (頂点の平均) がメッシュの中にあるか (複数メッシュにまたがるファイルで建物を重複させないため) */
function ringCenterInside(ring: number[], b: Boundary): boolean {
  let lng = 0, lat = 0;
  const n = ring.length / 2;
  for (let i = 0; i < ring.length; i += 2) {
    lng += ring[i];
    lat += ring[i + 1];
  }
  lng /= n;
  lat /= n;
  return b.minLat <= lat && lat < b.maxLat && b.minLng <= lng && lng < b.maxLng;
}

/** 取得した GML の中身 → メッシュ 1 枚分の建物 */
export function buildMeshData(mesh: string, gmls: string[] | null): PlateauMeshData {
  if (gmls === null) return { covered: false, buildings: [] };
  const bounds = meshBoundary(mesh);
  const buildings: PlateauBuilding[] = [];
  for (const gml of gmls) {
    for (const building of parseCityGmlBuildings(gml)) {
      if (ringCenterInside(building.ring, bounds)) buildings.push(building);
    }
  }
  return { covered: true, buildings };
}

/**
 * 建物を指定の高さで切り出す (heightM より高い建物だけを残す)
 * 高さが不明な建物は UNKNOWN_BUILDING_HEIGHT_M とみなす
 */
export function sliceAtHeight(meshes: readonly { mesh: string; data: PlateauMeshData }[], heightM = VIEW_HEIGHT_M): PlateauObstacleMap {
  const obstacles: PlateauObstacle[] = [];
  const coveredMeshes = new Set<string>();
  for (const { mesh, data } of meshes) {
    if (!data.covered) continue;
    coveredMeshes.add(mesh);
    for (const building of data.buildings) {
      const height = building.height ?? UNKNOWN_BUILDING_HEIGHT_M;
      if (height > heightM) obstacles.push({ ring: building.ring, height });
    }
  }
  return { heightM, obstacles, coveredMeshes };
}

/**
 * 指定したメッシュの建物を取得する
 *
 * メッシュ単位でキャッシュし、未キャッシュのメッシュだけを取得する。
 * 取得 (キャッシュの読み書きを含む) に失敗したメッシュは結果に含めず (キャッシュもしない)、整備範囲外として扱う。
 * メッシュ数が上限を超える場合は何も取得しない。時間の上限を過ぎた後は、キャッシュ済みのメッシュだけを使う。
 */
export async function requirePlateauMeshes(
  meshes: readonly string[],
  { readCache, saveCache }: PlateauCacheManager,
  fetchMesh: PlateauMeshFetcher,
  { maxMeshes = MAX_PLATEAU_MESHES, budgetMs = PLATEAU_FETCH_BUDGET_MS }: PlateauFetchOptions = {},
): Promise<{ mesh: string; data: PlateauMeshData }[]> {
  const result: { mesh: string; data: PlateauMeshData }[] = [];
  if (meshes.length > maxMeshes) {
    console.warn(`PLATEAU のメッシュが ${meshes.length} 枚で上限 ${maxMeshes} 枚を超えるため、建物なしで探索します`);
    return result;
  }

  const deadline = Date.now() + budgetMs;
  let next = 0;
  let skipped = 0;
  const worker = async () => {
    while (next < meshes.length) {
      const mesh = meshes[next++];
      try {
        const cached = await readCache(mesh);
        if (cached) {
          result.push({ mesh, data: cached });
          continue;
        }
        if (Date.now() >= deadline) {
          skipped++;
          continue;
        }
        const data = buildMeshData(mesh, await fetchMesh(mesh));
        await saveCache(mesh, data);
        result.push({ mesh, data });
      } catch (e) {
        console.warn(`PLATEAU メッシュ ${mesh} の取得に失敗しました (建物なしで続行)`, e);
      }
    }
  };
  await Promise.all([...Array(Math.min(MAX_CONCURRENT_FETCHES, meshes.length))].map(worker));
  if (skipped > 0) {
    console.warn(`PLATEAU の取得が ${budgetMs}ms を超えたため、${skipped} 枚は建物なしで探索します`);
  }
  return result;
}

/**
 * 指定したメッシュの建物を取得し、heightM の高さで切り出した地図を返す
 * (requirePlateauMeshes と sliceAtHeight をまとめたもの)
 */
export async function requirePlateauObstacles(
  meshes: readonly string[],
  cacheManager: PlateauCacheManager,
  fetchMesh: PlateauMeshFetcher,
  options: PlateauFetchOptions = {},
): Promise<PlateauObstacleMap> {
  const fetched = await requirePlateauMeshes(meshes, cacheManager, fetchMesh, options);
  return sliceAtHeight(fetched, options.heightM ?? VIEW_HEIGHT_M);
}