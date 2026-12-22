/**
 * 移動モード (徒歩・自転車・車・バイク・大型トラック) ごとの既定パラメータ
 *
 * モードごとの道の種別・一方通行・急カーブの基準とスコアの重み (データ) をここで持つ。
 * スコアの重み (ソフトな好み) は defaultParameters で持ち、探索時に上書きもできる。
 *
 * 通行できるかどうかの判定 (ハード制約) は mode_rules.ts が持つ。
 */

import type z from "zod";
import type { ModeId } from "./mode_rules";
import type { paramsSchema, profileSchema, scoringSchema } from "../routes/api/path-find/query";

/**
 * 自動車が通る一般的な道路
 * (track / service は幅が分からないため、車系モードでは条件付き・割高で別に扱う)
 */
const MOTOR_ROADS = [
  "motorway", "motorway_link",
  "trunk", "trunk_link",
  "primary", "primary_link",
  "secondary", "secondary_link",
  "tertiary", "tertiary_link",
  "unclassified", "residential", "living_street",
];

/** 高速道路 (歩行者・自転車は通行不可) */
const MOTORWAYS = ["motorway", "motorway_link"];

const withoutMotorways = MOTOR_ROADS.filter((h) => !MOTORWAYS.includes(h));

/** 車・バイクで、幅が分からない道を割高にする倍率 (仮の値) */
const MOTOR_COST_FACTOR: Readonly<Record<string, number>> = { service: 2, track: 2 };

/** 幹線 (国道・主要地方道など)。徒歩には歩道があることが多く、自転車には車が速い道 */
const ARTERIALS = ["trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link"];

/** 種別の一覧に同じスコアを付ける */
function scoreAll(highways: readonly string[], score: number): Record<string, number> {
  return Object.fromEntries(highways.map((h) => [h, score]));
}

/**
 * 徒歩: 幅が広い道ほど高い。
 * 歩道が無い道は highway 種別の表 (幹線 0.7 / tertiary・unclassified 0.5 / 住宅地 0.6) に合わせる。
 * 3m 未満で歩道も無い道は車と同じ空間を共有するため、住宅地より低くする
 */
const WALK_MIX_BY_WIDTH: z.input<typeof profileSchema>["mixScoringByWidth"] = [
  { minWidth: 5.5, withoutSidewalk: 0.7, withSidewalk: 0.8 },
  { minWidth: 3, withoutSidewalk: 0.5, withSidewalk: 0.6 },
  { minWidth: 0, withoutSidewalk: 0.4, withSidewalk: 0.6 },
];

/**
 * 自転車: 幅が広い道ほど低い (車が速い)。
 * 歩道が無い道は highway 種別の表 (幹線 0.3 / tertiary 0.4 / unclassified 0.6 / 住宅地 0.7) に合わせる。
 * 自転車は狭い道ほど車が遅いため、歩道が無くても高い
 */
const BICYCLE_MIX_BY_WIDTH: z.input<typeof profileSchema>["mixScoringByWidth"] = [
  { minWidth: 5.5, withoutSidewalk: 0.3, withSidewalk: 0.4 },
  { minWidth: 3, withoutSidewalk: 0.6, withSidewalk: 0.6 },
  { minWidth: 0, withoutSidewalk: 0.7, withSidewalk: 0.7 },
];

/**
 * 車・バイク・大型トラック: 歩行者・自転車から分かれているほど高い。
 * 歩道が無い道は highway 種別の表 (幹線 0.8 / 住宅地 0.3) を目安にし、3〜5.5m はその中間の 0.5 とする。
 * 歩道がある道は、両側 0.8 / 片側 0.6 に近づける
 */
const MOTOR_MIX_BY_WIDTH: z.input<typeof profileSchema>["mixScoringByWidth"] = [
  { minWidth: 5.5, withoutSidewalk: 0.8, withSidewalk: 0.8 },
  { minWidth: 3, withoutSidewalk: 0.5, withSidewalk: 0.7 },
  { minWidth: 0, withoutSidewalk: 0.3, withSidewalk: 0.6 },
];


/**
 * 車・バイク: すれ違えるか
 * - 3m 未満: 1 台通るのがやっと
 * - 3〜5.5m: 1 車線の道路 (標準 4m)。すれ違いが難しい
 * - 5.5〜13m: 2 車線
 * - 13m 以上: 多車線
 * 混在スコアは歩行者・自転車から分かれているほど高い
 */
const MOTOR_SCORING: Pick<
  z.input<typeof profileSchema>,
  "mixScoringByWidth" | "mixScoringDefault" | "widthScoring"
> = {
  widthScoring: [
    { minWidth: 5.5, score: 1.0 },
    { minWidth: 3, score: 0.4 },
    { minWidth: 0, score: 0.1 },
  ],
  mixScoringByWidth: MOTOR_MIX_BY_WIDTH,
};

const DEFAULT_WIDTH_SCORING: z.input<typeof profileSchema>["widthScoring"] = [
  { minWidth: 5.5, score: 1.0 },
  { minWidth: 3.0, score: 0.7 },
  { minWidth: 0.0, score: 0.1 },
];

/** 自転車: 3〜5.5m が一番危ない (車がすぐ横を追い越す) */
const BICYCLE_WIDTH_SCORING: z.input<typeof profileSchema>["widthScoring"] = [
  { minWidth: 5.5, score: 1.0 },
  { minWidth: 3.0, score: 0.5 },
  { minWidth: 0.0, score: 0.6 },
];


export const MODE_PROFILES: Record<
  ModeId,
  z.input<typeof profileSchema> & { name: string, defaultParameters: z.input<typeof paramsSchema> }
> = {
  /**
  * 徒歩: 車から分かれているほど安全
  * - 歩行者専用の道 (footway / pedestrian / path / steps) が最も高い
  * - 幹線は歩道が整備されていることが多いので、住宅地の道より高くする
  * - 車道幅員は歩行者の安全にあまり関係しないため、幅員スコアは従来どおりとし、重みを小さくする
  */
  walk: {
    name: "徒歩",
    // 徒歩と自転車は同じ重みとし、違いは混在スコアの中身 (何から分かれているか) で出す (仮の値)。
    // 変更前 (混在 0.3・視界 0.5・幅員 0.2) から、混在を 0.3 → 0.5 に上げ、視界を 0.5 → 0.3 に下げた (幅員は 0.2 のまま)。
    // - 混在: 歩行者・自転車にとっては車と分かれていることが最も大事なため重くする
    // - 視界: 視界スコアは道路構造令の最小曲線半径 (車の設計速度ごと) を基準にした車向けの指標で、
    //   徒歩 (約 5km/h)・自転車の速さでは見通しの影響が車より小さいため軽くする
    // - 幅員: 車道の幅は歩行者・自転車の安全に直接は効かないため、軽いまま (0.2) とする
    defaultParameters: { lambda: 1, mix_score_weight: 0.5, view_score_weight: 0.3, width_score_weight: 0.2 },

    highways: new Set([...withoutMotorways, "service", "track", "footway", "path", "pedestrian", "steps"]),
    conditionalHighways: new Set(["cycleway"]),
    accessKeys: ["access", "foot"],
    allowMotorroad: false,
    ignoreOneway: true,
    widthScoring: DEFAULT_WIDTH_SCORING,
    mixScoringByWidth: WALK_MIX_BY_WIDTH,
    mixScoringByHighway: {
      footway: 1.0, pedestrian: 1.0, path: 1.0, steps: 1.0,
      ...scoreAll(ARTERIALS, 0.7),
      cycleway: 0.6, residential: 0.6, living_street: 0.6,
      tertiary: 0.5, tertiary_link: 0.5, unclassified: 0.5, service: 0.5, track: 0.5,
    },
    mixScoringDefault: 0.3,
    // 徒歩 80m を 1 分 (不動産の表示に関する公正競争規約の徒歩所要時間) = 4.8 km/h
    speed: { kind: "constant", kmh: 4.8 },
    // 歩行者は曲がること自体の負担が小さい (仮の値)
    turnPenaltySeconds: { straight: 0, follow: 0, left: 2, right: 2, uturn: 5 },
  },

  /**
  * 自転車: 速い車から分かれているほど安全
  * - 自転車道 (cycleway) が最も高く、歩行者用の道 (自転車通行可のとき通れる) が次に高い
  * - 幹線は車が速く、自転車レーンのタグもほぼ無い (cycleway タグの付与率 0.01%) ため低くする
  * - 住宅地の道は車が遅いので比較的高くする
  */
  bicycle: {
    name: "自転車",
    // 徒歩と同じ重み (理由は徒歩を参照)
    defaultParameters: { lambda: 1, mix_score_weight: 0.5, view_score_weight: 0.3, width_score_weight: 0.2 },

    highways: new Set([...withoutMotorways, "service", "track", "cycleway", "path"]),
    conditionalHighways: new Set(["footway", "pedestrian"]),
    accessKeys: ["access", "vehicle", "bicycle"],
    allowMotorroad: false,
    ignoreOneway: false,
    onewayKeys: ["oneway:bicycle"],
    widthScoring: BICYCLE_WIDTH_SCORING,
    mixScoringByWidth: BICYCLE_MIX_BY_WIDTH,
    mixScoringByHighway: {
      cycleway: 1.0,
      footway: 0.8, pedestrian: 0.8, path: 0.8,
      residential: 0.7, living_street: 0.7,
      unclassified: 0.6, service: 0.6, track: 0.6,
      tertiary: 0.4, tertiary_link: 0.4,
      ...scoreAll(ARTERIALS, 0.3),
    },
    mixScoringDefault: 0.3,
    // 15 km/h (仮の値。出典なし。所要時間の表示だけに使い、経路には影響しない)
    speed: { kind: "constant", kmh: 15 },
  },

  car: {
    name: "車",
    defaultParameters: { lambda: 1, mix_score_weight: 0.3, view_score_weight: 0.2, width_score_weight: 0.5 },

    // service (駐車場・施設内の道) は通れるが割高、track (農道・林道) は舗装されていれば通れるが割高
    highways: new Set([...MOTOR_ROADS, "service"]),
    pavedOnlyHighways: new Set(["track"]),
    highwayCostFactor: MOTOR_COST_FACTOR,
    conditionalHighways: new Set(),
    accessKeys: ["access", "vehicle", "motor_vehicle", "motorcar"],
    allowMotorroad: true,
    ignoreOneway: false,
    // 一般的な乗用車の寸法 (寸法制限の判定用の仮の値)
    vehicle: { width: 1.8, height: 1.6, weight: 2 },
    sharpTurnMinRadius: 0,
    // 高速道路の法定速度 100 km/h (一般道路は travel_speed.ts の法定速度)
    speed: { kind: "motor", motorwayKmh: 100 },
    ...MOTOR_SCORING,
    // 一方通行: 対向車が来ないので、3m 以上 (1 車線の最小) あれば満点
    oneWayWidthScoring: [
      { minWidth: 3, score: 1.0 },
      { minWidth: 0, score: 0.4 },
    ],
  },

  motorcycle: {
    name: "バイク",
    defaultParameters: { lambda: 1, mix_score_weight: 0.3, view_score_weight: 0.3, width_score_weight: 0.4 },

    // 原付は対象外とし、全てのバイクが高速道路を通行できるものとして扱う
    // track / service の扱いは車と同じ
    highways: new Set([...MOTOR_ROADS, "service"]),
    pavedOnlyHighways: new Set(["track"]),
    highwayCostFactor: MOTOR_COST_FACTOR,
    conditionalHighways: new Set(),
    accessKeys: ["access", "vehicle", "motor_vehicle", "motorcycle"],
    allowMotorroad: true,
    ignoreOneway: false,
    // 大型バイクの寸法 (寸法制限の判定用の仮の値)
    vehicle: { width: 1.0, height: 1.5, weight: 0.5 },
    sharpTurnMinRadius: 0,
    // 原付は対象外としているので、高速道路は車と同じ 100 km/h
    speed: { kind: "motor", motorwayKmh: 100 },
    ...MOTOR_SCORING,
    // バイクは車幅が狭いので、車より狭い道でもすれ違える
    widthScoring: [
      { minWidth: 5.5, score: 1.0 },
      { minWidth: 3, score: 0.7 },
      { minWidth: 0, score: 0.3 },
    ],
    // 一方通行: 3m 未満でもバイク 1 台なら余裕がある
    oneWayWidthScoring: [
      { minWidth: 3, score: 1.0 },
      { minWidth: 0, score: 0.7 },
    ],
  },

  /**
  * 大型トラック: すれ違いに余裕があるか (車幅 2.5m のため車より厳しくする)
  * 対面通行で 5.5m 未満の道は探索時に除外するので、3〜5.5m は主に一方通行の道
  */
  truck: {
    name: "大型トラック",
    defaultParameters: { lambda: 1, mix_score_weight: 0.1, view_score_weight: 0.3, width_score_weight: 0.6 },

    // track (農道・林道) は舗装されていても通れない。service (配送先の敷地など) は通れるが割高
    highways: new Set([...MOTOR_ROADS.filter((h) => h !== "living_street"), "service"]),
    highwayCostFactor: { service: 2 },
    conditionalHighways: new Set(),
    accessKeys: ["access", "vehicle", "motor_vehicle", "hgv"],
    allowMotorroad: true,
    ignoreOneway: false,
    // 幅・高さは保安基準の上限。総重量は仮の値 (大型貨物自動車等 = 総重量8t以上 に該当する想定)
    vehicle: { width: 2.5, height: 3.8, weight: 20 },
    // 車両制限令 第5条・第6条 (幅 2.5m の車両):
    //   対面通行: (車道幅員 - 0.5m) / 2 ≥ 2.5m → 5.5m 以上 (市街地。市街地外は 5.0m 以上だが、厳しい方に合わせる)
    //   一方通行: 車道幅員 - 0.5m ≥ 2.5m → 3.0m 以上
    minRoadWidthLimit: { twoWay: 5.5, oneWay: 3.0 },
    // 最小回転半径 12m (保安基準第6条) に余裕を見た値 (仮の値)
    sharpTurnMinRadius: 20,
    // 大型トラックの高速道路の法定速度 90 km/h (2024-04-01 から。トレーラーは 80 km/h のまま)
    speed: { kind: "motor", motorwayKmh: 90 },
    // 大型車の右折は、対向車の切れ目を待つ時間が長く、曲がり切るのにも時間がかかるので、
    // 利用者の設定と関係なく自動で避ける (1 回を 20 秒の遠回りとみなす。仮の値)
    turnPenaltySeconds: { straight: 0, follow: 0, left: 0, right: 20, uturn: 0 },
    widthScoring: [
      { minWidth: 6.5, score: 1.0 },
      { minWidth: 5.5, score: 0.8 },
      { minWidth: 3, score: 0.2 },
      { minWidth: 0, score: 0.1 },
    ],
    oneWayWidthScoring: [
      { minWidth: 3.5, score: 1.0 },
      { minWidth: 3, score: 0.7 },
      { minWidth: 0, score: 0.1 },
    ],
    mixScoringByWidth: MOTOR_MIX_BY_WIDTH,
    // mixScoringByHighway が無いので scoreMix では使わない
    mixScoringDefault: 0.1,
  },
};

export const MODE_IDS = Object.keys(MODE_PROFILES) as ModeId[];
