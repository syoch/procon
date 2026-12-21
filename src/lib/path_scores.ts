/**
 * 経路が通った辺のスコアを集計する (コンソールで確かめるためのもの)
 *
 * 道の辺 (ComputedEdge) は幅員・混在・視界 (カーブ) の 3 つを持つ。
 * 交差点の中の辺 (MapVCrossEdge) は、曲がり方の回数と PLATEAU の見通し度を集計する。
 */

import { distanceOf } from "./utils/haversine";
import { TURN_LABELS } from "./turn";

/** 交差点の中の辺 1 本の情報 */
export type IntersectionViewParts = {
  /** 曲がり方 (turn.ts) */
  turn: App.TurnKind;
  /** 曲がる角度 [度]。左が正、右が負 */
  turnAngle: number;
  /** 進入方向からの PLATEAU の見通し度 (建物データが無い交差点は null) */
  plateau: number | null;
};

/** 平均 (単純平均と、道の長さで重みを付けた平均) */
export type ScoreAverage = { mean: number | null; weighted: number | null; count: number };

export type PathScoreSummary = {
  width: ScoreAverage;
  mix: ScoreAverage;
  /** 道の途中のカーブから求めた視界スコア */
  roadCurve: ScoreAverage;
  /** 交差点での曲がり方ごとの回数 */
  turns: Record<App.TurnKind, number>;
  /** 信号のある交差点の数 */
  signals: number;
  /** 一時停止の数 */
  stops: number;
  /** PLATEAU の見通し度 (建物データがある交差点だけ) */
  plateau: ScoreAverage;
};

function average(values: { score: number; weight: number }[]): ScoreAverage {
  if (values.length === 0) return { mean: null, weighted: null, count: 0 };
  const mean = values.reduce((sum, v) => sum + v.score, 0) / values.length;
  const totalWeight = values.reduce((sum, v) => sum + v.weight, 0);
  const weighted = totalWeight > 0 ? values.reduce((sum, v) => sum + v.score * v.weight, 0) / totalWeight : null;
  return { mean, weighted, count: values.length };
}

/**
 * @param mapData 探索に使ったグラフ (経路の道の辺は探索中に ComputedEdge に置き換わっている)
 * @param pathEdges 経路の辺列
 * @param intersectionParts 交差点の中の辺ごとの視界スコアの内訳
 */
export function summarizePathScores(
  mapData: App.SearchGraph,
  pathEdges: App.EdgeId[],
  intersectionParts: ReadonlyMap<App.EdgeId, IntersectionViewParts>,
): PathScoreSummary {
  const width: { score: number; weight: number }[] = [];
  const mix: { score: number; weight: number }[] = [];
  const roadCurve: { score: number; weight: number }[] = [];
  const turns: Record<App.TurnKind, number> = { straight: 0, follow: 0, left: 0, right: 0, uturn: 0 };
  let signals = 0;
  let stops = 0;
  const plateau: { score: number; weight: number }[] = [];

  for (const id of pathEdges) {
    const edge = mapData.edges[id];
    if (!edge) continue;
    if (edge.type === "ComputedEdge") {
      const length = edge.segments.reduce((sum, s) => sum + distanceOf(s.begin_coordinate, s.end_coordinate), 0);
      width.push({ score: edge.width_score, weight: length });
      mix.push({ score: edge.mix_score, weight: length });
      roadCurve.push({ score: edge.view_score, weight: length });
    } else if (edge.type === "MapVCrossEdge") {
      if (edge.signal) signals++;
      if (edge.stop) stops++;
      const parts = intersectionParts.get(id);
      if (!parts) continue;
      turns[parts.turn]++;
      if (parts.plateau !== null) plateau.push({ score: parts.plateau, weight: 1 });
    }
  }

  return {
    width: average(width),
    mix: average(mix),
    roadCurve: average(roadCurve),
    turns,
    signals,
    stops,
    plateau: average(plateau),
  };
}

/** コンソールに出す 1 行ずつの文字列 */
export function formatPathScores(summary: PathScoreSummary): string {
  const f = (v: number | null) => (v === null ? "-" : v.toFixed(3));
  const road = (label: string, a: ScoreAverage) => `  ${label}: 平均 ${f(a.mean)} / 距離加重 ${f(a.weighted)} (道 ${a.count} 本)`;
  const cross = (label: string, a: ScoreAverage) => `  ${label}: 平均 ${f(a.mean)} (交差点 ${a.count} か所)`;
  return [
    "経路のスコア:",
    road("幅員", summary.width),
    road("混在", summary.mix),
    road("視界 (道のカーブ)", summary.roadCurve),
    `  交差点の曲がり方: ${(Object.keys(TURN_LABELS) as App.TurnKind[]).map((k) => `${TURN_LABELS[k]} ${summary.turns[k]}`).join("、")}`,
    cross("視界 (PLATEAU の見通し)", summary.plateau),
    `  信号 ${summary.signals} か所、一時停止 ${summary.stops} か所`,
  ].join("\n");
}
