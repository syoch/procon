import { DEFAULT_TURN_PENALTY_SECONDS, type TurnPenaltySeconds } from "./turn";

/**
 * 「避けたいもの」(交差点で曲がる・信号・一時停止) の設定
 *
 * 利用者が画面で項目ごとに「考慮する (避ける) / しない」を選ぶ (AvoidToggles.svelte)。
 * 考慮する項目は「1 回 (1 か所) を何秒の遠回りとみなすか」(AVOID_SECONDS) に直し、探索で交差点のコストに足す (path_finder.ts)。
 * 速さ⇔安全のスライダー (λ) とは関係なくかかる (λ = 0 の最短距離のときもかかる)。
 * どれも考慮しないなら、交差点のコストはこれまでと同じになる。
 */

export type AvoidSettings = App.AvoidSettings;
export type AvoidItem = keyof AvoidSettings;

/** 項目 (画面に並べる順) */
export const AVOID_ITEMS: readonly AvoidItem[] = ["turn", "signal", "stop"];

/** 項目の表示名 */
export const AVOID_ITEM_LABELS: Readonly<Record<AvoidItem, string>> = {
  turn: "交差点で曲がる",
  signal: "信号",
  stop: "一時停止",
};

/**
 * 考慮するとき、1 回 (1 か所) を何秒の遠回りとみなすか (仮の値)
 * - 曲がる: 右折・左折・U ターン 1 回 (直進と道なりは 0)
 * - 信号: 信号のある交差点 1 か所 (待ち時間の平均の目安)
 * - 一時停止: 1 か所 (止まって左右を確かめて発進するまで)
 * 車系モードでは 1 秒 ≒ 60km/h で走る 16.7m 分 (turn.ts の secondsToCost)
 */
export const AVOID_SECONDS: Readonly<Record<AvoidItem, number>> = {
  turn: 20,
  signal: 30,
  stop: 10,
};

/** どれも考慮しない (既定値) */
export const NO_AVOID: AvoidSettings = { turn: false, signal: false, stop: false };

/** 曲がる動きとして数える曲がり方 (直進・道なりは数えない) */
export const isTurning = (turn: App.TurnKind | undefined) => turn === "left" || turn === "right" || turn === "uturn";

/**
 * 交差点の中の辺 1 本を通るときに足す秒数
 * @param edge 交差点の中の辺 (曲がり方・信号・一時停止の印が付いたもの)
 * @param avoid 利用者の設定 (省略時はどれも考慮しない)
 * @param modeTurnPenalty モードで常にかける曲がり方の罰 [秒] (ModeProfile の turnPenaltySeconds。大型トラックの右折など)
 */
export function avoidSeconds(
  edge: Pick<App.MapVCrossEdge, "turn" | "signal" | "stop">,
  avoid: AvoidSettings = NO_AVOID,
  modeTurnPenalty: TurnPenaltySeconds = DEFAULT_TURN_PENALTY_SECONDS,
): number {
  let seconds = 0;
  if (avoid.turn && isTurning(edge.turn)) seconds += AVOID_SECONDS.turn;
  if (avoid.signal && edge.signal) seconds += AVOID_SECONDS.signal;
  if (avoid.stop && edge.stop) seconds += AVOID_SECONDS.stop;
  seconds += modeTurnPenalty[edge.turn ?? "straight"];
  return seconds;
}

/** 経路の中の、交差点で曲がる回数・信号・一時停止の数 */
export type Maneuvers = {
  /** 交差点で曲がった回数 (右折・左折・U ターン) */
  turns: number;
  /** そのうち右折の回数 */
  rightTurns: number;
  /** 信号のある交差点の数 */
  signals: number;
  /** 一時停止の数 */
  stops: number;
};

/** 経路の辺列から、曲がる回数・信号・一時停止の数を数える */
export function countManeuvers(graph: App.SearchGraph, pathEdges: App.EdgeId[]): Maneuvers {
  const counts: Maneuvers = { turns: 0, rightTurns: 0, signals: 0, stops: 0 };
  for (const id of pathEdges) {
    const edge = graph.edges[id];
    if (edge?.type !== "MapVCrossEdge") continue;
    if (isTurning(edge.turn)) counts.turns++;
    if (edge.turn === "right") counts.rightTurns++;
    if (edge.signal) counts.signals++;
    if (edge.stop) counts.stops++;
  }
  return counts;
}
