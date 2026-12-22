/**
 * 国土地理院「地理院地図Vector」の道路中心線から、幅員の分かる車道の区間を取り出す
 *
 * 出典: 国土地理院 地理院地図Vector (提供実験) のベクトルタイル (experimental_bvmap)
 *       https://github.com/gsi-cyberjapan/gsimaps-vector-experiment
 * 属性の意味: 地理院地図Vector 属性一覧 https://maps.gsi.go.jp/help/pdf/vector/attribute.pdf
 *
 * 幅員は道路縁 (歩道・路肩などを含む最も外側の線) の間で測った値 (平成24年電子地形図25000図式 第21条)。
 * 車道だけの幅ではないので、車両制限令の「車道の幅員」とは一致しない。
 */

import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { GsiTile } from ".";

/** 国土地理院の道路中心線の 1 区間 (線を頂点ごとに分解したもの) */
export type GsiRoadSegment = {
  begin: App.Coordinate;
  end: App.Coordinate;
  /** 幅員区分の代表値 [m] (19.5m 以上で実幅員 Width が分かる道は実幅員) */
  width: number;
};

/** 道路中心線が入っているレイヤーの名前 (道路縁なども同じレイヤーに入っている) */
export const ROAD_LAYER = "road";

/**
 * 車道として使う道路中心線の地物種別コード (ftCode)
 * 旧データ (道路中心線 experimental_rdcl) の種別「通常部」と重なるもの。
 * 長岡駅周辺のタイル 9 枚で、2701 は 1,244 本中 1,182 本が通常部と重なり、庭園路とは 1 本も重ならなかった。
 * 2703 (3 本) も通常部と重なった。2711 は庭園路 9 本・通常部 7 本に重なったので使わない。
 * (コードの一覧は属性一覧に載っていないため、実データとの照合で決めた。2026-12-22)
 */
export const ROAD_CENTERLINE_FT_CODES: ReadonlySet<number> = new Set([2701, 2703]);

/**
 * 幅員区分 (rnkWidth) → 区分の中の代表値 [m]
 * 区分の境界 (3m / 5.5m / 13m / 19.5m) をまたがない値にしている
 * 値は属性一覧による: 0: 3m未満、1: 3m以上5.5m未満、2: 5.5m以上13m未満、3: 13m以上19.5m未満、4: 19.5m以上、5: その他、6: 不明
 */
const WIDTH_CLASS_TO_METERS: Readonly<Record<number, number>> = {
  0: 2.0,
  1: 4.0,
  2: 8.0,
  3: 15.0,
  4: 20.0,
};

/** 19.5m 以上の区分 (rnkWidth = 4) */
const WIDEST_CLASS = 4;
/** 実幅員 Width として受け付ける上限 [m] (単位は属性一覧に書かれていないため、m とみなせない値は使わない) */
const MAX_PLAUSIBLE_WIDTH_M = 100;

/** 幅員区分を代表値 [m] に直す (その他・不明・範囲外の区分は undefined) */
export function widthClassToMeters(rnkWidth: unknown): number | undefined {
  return typeof rnkWidth === "number" ? WIDTH_CLASS_TO_METERS[rnkWidth] : undefined;
}

/**
 * 道の幅 [m] を決める
 * 実幅員 Width は 19.5m 以上の道にしか入っていない (長岡駅周辺では 144 本中 17 本、すべて 19.5m 以上の区分) ので、
 * 19.5m 以上の区分で、Width が区分と矛盾しない値 (19.5m 以上) のときだけ使う。それ以外は区分の代表値
 */
export function roadWidthMeters(rnkWidth: unknown, width: unknown): number | undefined {
  const byClass = widthClassToMeters(rnkWidth);
  if (byClass === undefined) return undefined;
  if (rnkWidth === WIDEST_CLASS && typeof width === "number" && width >= 19.5 && width <= MAX_PLAUSIBLE_WIDTH_M) {
    return width;
  }
  return byClass;
}

/**
 * 国土地理院のベクトルタイル (展開済みの pbf) から、幅員の分かる車道の区間を取り出す
 *
 * pbf の読み取りには @mapbox/vector-tile と pbf を使う
 *
 * @param pbf 地理院地図Vector のタイル 1 枚 (展開済み)
 * @param tile タイル番号 (タイル内の座標を緯度経度に直すのに使う)
 * @param zoom ズームレベル
 */
export function parseGsiRoadTile(pbf: Uint8Array, tile: GsiTile, zoom: number): GsiRoadSegment[] {
  const result: GsiRoadSegment[] = [];
  const layer = new VectorTile(new PbfReader(pbf)).layers[ROAD_LAYER];
  if (!layer) return result;
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    // 車道 (旧データの通常部に当たる中心線) だけを使う。庭園路 (公園・工場内) や道路縁の線は使わない
    const ftCode = feature.properties.ftCode;
    if (typeof ftCode !== "number" || !ROAD_CENTERLINE_FT_CODES.has(ftCode)) continue;
    const width = roadWidthMeters(feature.properties.rnkWidth, feature.properties.Width);
    if (width === undefined) continue;

    // タイルの外に少しはみ出した部分 (隣のタイルと重なる部分) も含めるが、対応付けは最も近い線を採るので影響しない
    const geometry = feature.toGeoJSON(tile.x, tile.y, zoom).geometry;
    const lines = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
    for (const line of lines) {
      for (let j = 0; j < line.length - 1; j++) {
        result.push({
          begin: { lat: line[j][1], lng: line[j][0] },
          end: { lat: line[j + 1][1], lng: line[j + 1][0] },
          width,
        });
      }
    }
  }
  return result;
}

export function validateGsiRoadTile(data: unknown): data is GsiRoadSegment[] {
  if (!Array.isArray(data)) return false;
  for (const seg of data) {
    if (typeof seg !== "object" || seg === null) return false;
    const s = seg as Record<string, unknown>;
    if (
      typeof s.begin !== "object" ||
      s.begin === null ||
      typeof (s.begin as Record<string, unknown>).lat !== "number" ||
      typeof (s.begin as Record<string, unknown>).lng !== "number"
    ) {
      return false;
    }
    if (
      typeof s.end !== "object" ||
      s.end === null ||
      typeof (s.end as Record<string, unknown>).lat !== "number" ||
      typeof (s.end as Record<string, unknown>).lng !== "number"
    ) {
      return false;
    }
    if (typeof s.width !== "number") return false;
  }
  return true;
}
