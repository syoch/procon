/**
 * 交差点での曲がり方 (直進・道なり・左折・右折・U ターン) の判定と、曲がり方ごとの罰
 *
 * 交差点は進入方向ごとのノードに分かれていて (cross_transform.js)、「どこから入ってどこへ出るか」が
 * 交差点の中の辺 (MapVCrossEdge) 1 本に対応する。その辺に曲がり方を持たせ、
 * 利用者が「交差点で曲がる」を避けるよう選んだときに探索で罰を足す (avoid.ts、path_finder.ts)。
 *
 * - 向きは交差点のすぐ隣のノードではなく、道に沿って LEG_SAMPLE_M 先の点で測る
 *   (交差点の近くで道が少し曲がっていても、曲がり方を取り違えないため)
 * - 入る道と出る道が同じ道 (name か ref が同じ) なら、角度があっても「道なり」として罰を付けない
 *   (幹線が交差点で向きを変える所で、毎回曲がったと数えないため)
 * - 罰は「何秒の遠回りに相当するか」で決め、secondsToCost でモードの速度を使って道のコストと同じ単位に直す
 */

import { REFERENCE_KMH, type SpeedProfile } from "../routes/api/path-find/travel_speed";

export type TurnKind = App.TurnKind;

/** 交差点から道に沿ってこの距離 [m] 先の点で、道の向きを測る */
export const LEG_SAMPLE_M = 20;
/** 向きの差がこれ未満なら直進 [度] */
export const STRAIGHT_MAX_DEG = 30;
/** 向きの差がこれより大きければ U ターン [度] */
export const UTURN_MIN_DEG = 150;

/** 曲がり方ごとの罰 [秒] */
export type TurnPenaltySeconds = Readonly<Record<TurnKind, number>>;

/**
 * モードごとの罰 (ModeProfile の turnPenaltySeconds) を省略したときの値 [秒]。罰なし。
 * 曲がるのを避けるかどうかは利用者が「避けたいもの」で選ぶ (avoid.ts)。
 * モードの罰は、利用者の設定と関係なく常に避けたい曲がり方 (大型トラックの右折など) にだけ使う
 */
export const DEFAULT_TURN_PENALTY_SECONDS: TurnPenaltySeconds = {
  straight: 0,
  follow: 0,
  left: 0,
  right: 0,
  uturn: 0,
};

/** 曲がり方の表示名 */
export const TURN_LABELS: Readonly<Record<TurnKind, string>> = {
  straight: "直進",
  follow: "道なり",
  left: "左折",
  right: "右折",
  uturn: "Uターン",
};

/**
 * 秒を、道のコストと同じ単位 (距離 [m]) に直す。
 * 車系モードの道のコストは基準の速度 (60km/h) で走る距離に換算してある (travel_speed.ts) ので、その速度で何 m 進むかにする。
 * 徒歩・自転車はそのモードの速度で何 m 進むか
 */
export function secondsToCost(seconds: number, speed?: SpeedProfile): number {
  const kmh = speed?.kind === "constant" ? speed.kmh : REFERENCE_KMH;
  return (seconds * kmh) / 3.6;
}

const EARTH_RADIUS_M = 6371008.8;

/** 交差点を原点とした平面座標 [m] (東が x、北が y) */
function toXY(origin: App.Coordinate, c: App.Coordinate) {
  const cosLat = Math.cos((origin.lat * Math.PI) / 180);
  return {
    x: (((c.lng - origin.lng) * Math.PI) / 180) * cosLat * EARTH_RADIUS_M,
    y: (((c.lat - origin.lat) * Math.PI) / 180) * EARTH_RADIUS_M,
  };
}

/**
 * 交差点 nodeId から edgeId の道に沿って、LEG_SAMPLE_M 進んだ点の座標 (交差点を原点とした平面座標 [m])。
 * 途中で別の交差点や行き止まりに着いたら、その点で止める
 */
function legPoint(graph: App.OSMGraph, nodeId: App.NodeId, edgeId: App.EdgeId) {
  const origin = graph.nodes[nodeId].coordinate;
  let current = nodeId;
  let edge = graph.edges[edgeId];
  let point = { x: 0, y: 0 };
  let traveled = 0;
  const visited = new Set([nodeId]);

  while (edge) {
    const nextId = edge.begin === current ? edge.end : edge.begin;
    const next = toXY(origin, graph.nodes[nextId].coordinate);
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    if (traveled + length >= LEG_SAMPLE_M && length > 0) {
      const t = (LEG_SAMPLE_M - traveled) / length;
      return { x: point.x + (next.x - point.x) * t, y: point.y + (next.y - point.y) * t };
    }
    traveled += length;
    point = next;
    visited.add(nextId);

    // 次数 2 のノード (交差点でない、道の途中の点) だけ先へ進む
    const nextNode = graph.nodes[nextId];
    if (nextNode.edges.length !== 2) break;
    const following = nextNode.edges.find((id) => id !== edge.id);
    if (!following) break;
    const followingEdge = graph.edges[following];
    const after = followingEdge.begin === nextId ? followingEdge.end : followingEdge.begin;
    if (visited.has(after)) break;
    current = nextId;
    edge = followingEdge;
  }
  return point;
}

/** 道の名前または路線番号が同じか (どちらも空でないこと) */
function isSameRoad(a: App.OSMEdge, b: App.OSMEdge): boolean {
  const same = (key: string) => {
    const x = a.tags?.[key];
    const y = b.tags?.[key];
    return !!x && x === y;
  };
  return same("name") || same("ref");
}

/**
 * 交差点 nodeId に fromEdgeId の道から入り、toEdgeId の道へ出るときの曲がり方
 *
 * @param graph 交差点変換前の OSM グラフ
 * @returns 曲がり方と、曲がる角度 [度] (左が正、右が負。-180〜180)
 */
export function classifyTurn(
  graph: App.OSMGraph,
  nodeId: App.NodeId,
  fromEdgeId: App.EdgeId,
  toEdgeId: App.EdgeId,
): { turn: TurnKind; angle: number } {
  const from = legPoint(graph, nodeId, fromEdgeId);
  const to = legPoint(graph, nodeId, toEdgeId);
  // 進入の向き: 入ってくる道の点 → 交差点、退出の向き: 交差点 → 出ていく道の点
  const ax = -from.x, ay = -from.y;
  const bx = to.x, by = to.y;
  if (Math.hypot(ax, ay) === 0 || Math.hypot(bx, by) === 0) {
    // 座標が重なっていて向きが分からない
    return { turn: "straight", angle: 0 };
  }
  // 外積が正なら反時計回り (左に曲がる)
  const angle = (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI;
  const abs = Math.abs(angle);

  let turn: TurnKind;
  if (abs < STRAIGHT_MAX_DEG) turn = "straight";
  else if (abs > UTURN_MIN_DEG) turn = "uturn";
  else turn = angle > 0 ? "left" : "right";

  if ((turn === "left" || turn === "right") && isSameRoad(graph.edges[fromEdgeId], graph.edges[toEdgeId])) {
    turn = "follow";
  }
  return { turn, angle };
}
