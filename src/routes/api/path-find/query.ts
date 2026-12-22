import { z } from 'zod';
import { DEFAULT_TURN_PENALTY_SECONDS } from '$lib/turn';

const coordinateSchema = z.object({
  lat: z.number(),
  lng: z.number()
});

export const paramsSchema = z.object({
  mix_score_weight: z.number(),
  view_score_weight: z.number(),
  width_score_weight: z.number(),
  // 安全をどれだけ重視するか (0 で最短, 負の値は「危ない道ほど得」になるので許さない)
  lambda: z.number().min(0),
  // 避けたいもの (交差点で曲がる・信号・一時停止)。true の項目を避ける。省略時はどれも避けない
  avoid: z.object({
    turn: z.boolean(),
    signal: z.boolean(),
    stop: z.boolean(),
  }).optional(),
});

const vehicleSizeSchema = z.object({
  width: z.number(), // 単位は m
  height: z.number(), // 単位は m
  weight: z.number(), // 単位は t
});

const turnKindSchema = z.union([
  z.literal("straight"),
  z.literal("follow"),
  z.literal("left"),
  z.literal("right"),
  z.literal("uturn"),
]);

export const scoringSchema = z.strictObject({
  // 幅員スコアの計算
  widthScoring: z.array(z.object({
    minWidth: z.number(), // 単位は m
    score: z.number(), // 採用するスコア
  })),

  // 一方通行の道の幅員スコア (対向車が来ないので、対面通行より狭くても高い)
  // 省略時は widthScoring を使う
  oneWayWidthScoring: z.array(z.object({
    minWidth: z.number(), // 単位は m
    score: z.number(), // 採用するスコア
  })).optional(),

  // 幅員から混在スコアを導出するための定義
  // 幅員情報が無い場合は highway 種別から混在スコアを導出する
  mixScoringByWidth: z.array(z.object({
    minWidth: z.number(), // 単位は m
    withoutSidewalk: z.number(), // 歩道なしのときのスコア
    withSidewalk: z.number(), // 歩道ありのときのスコア
  })),

  // highway 種別から混在スコアを導出するための定義
  // 幅員情報から導出できる場合はこれらは使われない
  mixScoringByHighway: z.record(z.string(), z.number()).default(() => ({})),
  mixScoringDefault: z.number().optional(),
});

/** 配列で届いたら Set に変換する */
const stringSetSchema = z.union([
  z.set(z.string()),
  z.array(z.string()).transform((values) => new Set(values)),
]);

export const profileSchema = z.strictObject({
  // 通行可能な highway 種別
  highways: stringSetSchema.readonly(),

  // 舗装されている場合に限り通行可能な highway 種別
  // 舗装されている場合 := tracktype=grade1 または、 タグ surface が舗装されてる状態
  pavedOnlyHighways: stringSetSchema.default(() => new Set<string>()),

  // highway 種別事にかけるコスト倍率
  // 避けたい道の指定で使う
  highwayCostFactor: z.record(z.string(), z.number()).default(() => ({})),


  // 参照する access 系タグのリスト
  // 後ろのキーほど優先される
  accessKeys: z.array(z.string()).default([]),

  // 使用された access 系タグによって通行可能として扱われる highway 種別
  conditionalHighways: stringSetSchema.default(() => new Set<string>()),

  // 自動車専用道路を通行できるか
  allowMotorroad: z.boolean().default(false),
}).and(z.discriminatedUnion("ignoreOneway", [
  z.strictObject({ ignoreOneway: z.literal(true) }),

  z.strictObject({
    // `oneway` タグの代わりに使う一方通行タグのリスト
    // 付いていれば `oneway` タグより優先して判定に用いられる
    onewayKeys: z.array(z.string()).default([]),

    // 一方通行を無視するか
    ignoreOneway: z.union([z.literal(false), z.undefined()]).default(false),
  }),
])).and(z.strictObject({
  // 通行する車両の寸法
  vehicle: vehicleSizeSchema.optional(),

  // 通れる道の幅の下限 [m]
  minRoadWidthLimit: z.strictObject({
    twoWay: z.number(), // 対面通行の道
    oneWay: z.number(), // 一方通行の道
  }).optional(),
  /**
   * 想定速度 (travel_speed.ts)車系モードは経路のコストを所要時間で測る
   * 徒歩・自転車は速度一定 (経路は距離のまま所要時間の表示だけに使う)
   */
  speed: z.union([
    z.object({ kind: z.literal("constant"), kmh: z.number() }),
    z.object({ kind: z.literal("motor"), motorwayKmh: z.number() }),
  ]),

  // 通行方法別の、交差点でのコスト (秒)
  turnPenaltySeconds: z.record(turnKindSchema, z.number()).default(() => ({ ...DEFAULT_TURN_PENALTY_SECONDS })),

  // 急カーブ判定の曲線半径の下限 [m]
  // 道の基準値とこの値の大きい方より急なカーブを急カーブとする
  // 未指定なら急カーブを検出しない
  sharpTurnMinRadius: z.number().optional(),
}))
  .and(scoringSchema);

export const pathFindReqSchema = z.strictObject({
  begin: coordinateSchema,
  end: coordinateSchema,

  parameters: paramsSchema,
  profile: profileSchema,
});
