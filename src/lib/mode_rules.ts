/**
 * 移動モード (徒歩・自転車・車・バイク・大型トラック) ごとの通行ルール
 *
 * 通行できるかどうか (ハード制約) はここで一元的に判定する。
 * モードごとの道の種別や既定パラメータ (データ) は mode_profiles.ts が持つ。
 *
 * 参考:
 * - access 系タグの階層 (具体的なキーほど優先): https://wiki.openstreetmap.org/wiki/JA:Key:access
 * - 大型貨物自動車の規制 (hgv): https://wiki.openstreetmap.org/wiki/JA:Key:hgv
 * - 歩行者・自転車・原付などの高速道路/自動車専用道路の通行禁止: 道路法第48条の11、高速自動車国道法第17条
 * - 自動車の大きさの上限 (幅2.5m・高さ3.8m): 道路運送車両の保安基準 第2条
 */

import { trimOSMDataByWay } from "./osm/osm-data";
import type { profileSchema } from "../routes/api/path-find/query";
import type z from "zod";

export type ModeId = "walk" | "bicycle" | "car" | "motorcycle" | "truck";

/** 車両の寸法 (寸法制限タグ maxwidth / maxheight / maxweight の判定に使う) */
export type VehicleSize = {
  /** 幅 [m] */
  width: number;
  /** 高さ [m] */
  height: number;
  /** 総重量 [t] */
  weight: number;
};

/** 通行を認めない access 系タグの値 (これ以外の値は通行可として扱う) */
const DENY_VALUES = new Set(["no", "private", "agricultural", "forestry", "permit", "military"]);
/** 明示的な許可とみなす値 (conditionalHighways の判定に使う) */
const EXPLICIT_ALLOW_VALUES = new Set(["yes", "designated", "permissive"]);

/** 舗装とみなす surface タグの値 */
const PAVED_SURFACES = new Set(["paved", "asphalt", "concrete", "concrete:plates", "concrete:lanes", "paving_stones", "sett", "chipseal"]);

/** 舗装されている道か (tracktype=grade1 は「舗装または固く締まった路面」) */
export function isPaved(tags: Record<string, string>): boolean {
  return tags.tracktype === "grade1" || PAVED_SURFACES.has(tags.surface);
}

/**
 * 寸法制限タグの値を数値に変換する ("4.5", "4.5m", "8 t" など)
 * 数値にできない値 ("default", "below_default" など) は undefined として扱い、制限なしとみなす
 */
export function parseDimension(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*(m|t)?$/i);
  if (!match) return undefined;
  const num = parseFloat(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * モード専用の一方通行タグ (onewayKeys) の値を返す (無ければ undefined = oneway タグに従う)
 */
export function resolveModeOneway(profile: z.infer<typeof profileSchema>, tags: Record<string, string>): string | undefined {
  if (profile.ignoreOneway) return undefined;
  for (const key of profile.onewayKeys ?? []) {
    if (tags[key] !== undefined) return tags[key];
  }
  return undefined;
}

/**
 * access 系タグを階層順に見て、最も具体的なキーの値を返す (どれも無ければ undefined)
 */
function resolveAccessValue(profile: z.infer<typeof profileSchema>, tags: Record<string, string>): string | undefined {
  let value: string | undefined = undefined;
  for (const key of profile.accessKeys) {
    if (tags[key] !== undefined) {
      value = tags[key];
    }
  }
  return value;
}

/**
 * OSM の way のタグから、そのモードで通行できるかを判定する
 *
 * @param profile 移動モード
 * @param tags way のタグ
 * @returns 通行できるなら true
 */
export function isAccessible(profile: z.infer<typeof profileSchema>, tags: Record<string, string>): boolean {
  const highway = tags.highway;
  if (!highway) return false;

  const access = resolveAccessValue(profile, tags);

  // 1. highway 種別
  if (profile.pavedOnlyHighways?.has(highway)) {
    // 舗装されている場合だけ通れる
    if (!isPaved(tags)) return false;
  } else if (!profile.highways.has(highway)) {
    if (!profile.conditionalHighways.has(highway)) return false;
    // タグで明示的に許可されている場合だけ通れる
    if (access === undefined || !EXPLICIT_ALLOW_VALUES.has(access)) return false;
  }

  // 2. 自動車専用道路
  if (!profile.allowMotorroad && tags.motorroad === "yes") return false;

  // 3. access 系タグ (具体的なキーが優先)
  if (access !== undefined && DENY_VALUES.has(access)) return false;

  // 4. 寸法制限 (車両のみ)
  if (profile.vehicle) {
    const maxwidth = parseDimension(tags.maxwidth);
    if (maxwidth !== undefined && maxwidth < profile.vehicle.width) return false;
    const maxheight = parseDimension(tags.maxheight);
    if (maxheight !== undefined && maxheight < profile.vehicle.height) return false;
    const maxweight = parseDimension(tags.maxweight);
    if (maxweight !== undefined && maxweight < profile.vehicle.weight) return false;
  }

  return true;
}

/**
 * 移動モードで通行できる way (と、それが参照するノード) だけを残す
 *
 * trimOSMDataByWayHighway が highway 種別だけで判定するのに対し、
 * こちらは access 系タグ・自動車専用道路・寸法制限なども含めて mode_rules.ts のルールで判定する。
 * また、モード専用の一方通行タグ (自転車の oneway:bicycle など) がある way は、そのタグで oneway を置き換える
 * (グラフ構築 (osm/graph.js) は oneway タグだけを見て通行方向を決めるため)。
 *
 * @param data OSM データ
 * @param profile 移動モード
 * @returns 通行できる way とそのノードだけを含む OSM データ
 */
export function trimOSMDataByMode(data: App.OSMData, profile: z.infer<typeof profileSchema>): App.OSMData {
  return trimOSMDataByWay(data, (way) => {
    const tags = way.tags ?? {};
    if (!isAccessible(profile, tags)) return null;

    const oneway = resolveModeOneway(profile, tags);
    if (oneway === undefined || oneway === tags.oneway) return way;
    // 元のデータ (キャッシュと共有) を書き換えないよう、タグを複製してから置き換える
    return { ...way, tags: { ...tags, oneway } };
  });
}
