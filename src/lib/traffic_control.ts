/**
 * 信号・一時停止の判定
 *
 * OSM のノードのタグ (highway=traffic_signals、highway=stop) を読み、
 * 交差点の中の向き付きの辺 (MapVCrossEdge、「どの道から入ってどの道へ出るか」) ごとに、
 * 「その交差点に信号があるか」「入る道に一時停止があるか」を決める (cross_transform.js から呼ぶ)。
 *
 * OSM での付け方のばらつきに合わせて、次のように判定する。
 * - 信号は、交差点のノードそのものか、交差点から SIGNAL_SEARCH_M 以内の道の上のノードに付いていれば、その交差点は信号あり
 *   (停止線の手前や横断歩道のノードに付けることも多いため)
 * - 中央分離帯のある大きな交差点は、交差点のノードが近くに 2〜4 つ並ぶ。同じ信号を何回も数えないように、
 *   入ってくる道を CLUSTER_M 以内さかのぼった所に信号ありの交差点があれば、その続きとみなして数えない
 * - 一時停止は、入ってくる道の交差点から STOP_SEARCH_M 以内のノードにあれば、その向きから入るときに止まる。
 *   direction タグ (way の向きに対して forward / backward) があれば、交差点へ向かう向きのときだけ数える。
 *   交差点のノードそのものに付いている一時停止は、どの向きから入っても止まるとみなす
 * - データが無い交差点は「信号なし・一時停止なし」になる (日本の OSM では一時停止の登録は少ない)
 */

import { distanceOf } from "./utils/haversine";

/** 交差点からこの距離 [m] 以内の信号は、その交差点の信号とみなす */
export const SIGNAL_SEARCH_M = 20;
/** 入ってくる道の、交差点からこの距離 [m] 以内の一時停止は、その交差点の手前の一時停止とみなす */
export const STOP_SEARCH_M = 30;
/** 入ってくる道をこの距離 [m] 以内さかのぼった所に信号ありの交差点があれば、同じ交差点の続きとみなす */
export const CLUSTER_M = 30;

/** ノードのタグから、信号・一時停止を読む (無ければ undefined) */
export function nodeControl(tags: Record<string, string> | undefined): App.NodeControl | undefined {
  if (!tags) return undefined;
  if (tags.highway === "traffic_signals" || tags.crossing === "traffic_signals" || tags.crossing_signals === "yes") {
    return { kind: "signals" };
  }
  if (tags.highway === "stop") {
    const direction = tags.direction === "forward" || tags.direction === "backward" ? tags.direction : undefined;
    return { kind: "stop", direction, all: tags.stop === "all" };
  }
  return undefined;
}

/** 交差点から 1 本の道に沿って調べた結果 */
type LegInfo = {
  /** SIGNAL_SEARCH_M 以内の道の上 (交差点を除く) に信号がある */
  signalNear: boolean;
  /** STOP_SEARCH_M 以内に、交差点へ向かう向きに効く一時停止がある */
  stopOnApproach: boolean;
  /** CLUSTER_M 以内に別の交差点 (次数 3 以上) があればその id */
  nearJunction: App.NodeId | null;
};

const isJunction = (graph: App.OSMGraph, nodeId: App.NodeId) => graph.nodes[nodeId].edges.length >= 3;

/** 交差点 nodeId から edgeId の道に沿って、交差点でない点 (次数 2) をたどりながら調べる */
function walkLeg(graph: App.OSMGraph, nodeId: App.NodeId, edgeId: App.EdgeId): LegInfo {
  const info: LegInfo = { signalNear: false, stopOnApproach: false, nearJunction: null };
  const limit = Math.max(SIGNAL_SEARCH_M, STOP_SEARCH_M, CLUSTER_M);
  let current = nodeId;
  let edge: App.OSMEdge | undefined = graph.edges[edgeId];
  let traveled = 0;
  const visited = new Set([nodeId]);

  while (edge) {
    const nextId: App.NodeId = edge.begin === current ? edge.end : edge.begin;
    traveled += distanceOf(graph.nodes[current].coordinate, graph.nodes[nextId].coordinate);
    if (traveled > limit || visited.has(nextId)) break;
    visited.add(nextId);

    if (isJunction(graph, nextId)) {
      if (traveled <= CLUSTER_M) info.nearJunction = nextId;
      break; // 別の交差点の信号・一時停止は、その交差点のもの
    }

    const control = graph.nodes[nextId].control;
    if (control?.kind === "signals" && traveled <= SIGNAL_SEARCH_M) {
      info.signalNear = true;
    }
    if (control?.kind === "stop" && traveled <= STOP_SEARCH_M) {
      // 交差点へ向かう車は nextId → current と進む。それが way の向き (begin → end) と同じなら forward
      const approachDirection = edge.begin === nextId ? "forward" : "backward";
      if (control.all || control.direction === undefined || control.direction === approachDirection) {
        info.stopOnApproach = true;
      }
    }

    const nextNode: App.MapNode = graph.nodes[nextId];
    if (nextNode.edges.length !== 2) break; // 行き止まり
    const currentEdgeId: App.EdgeId = edge.id;
    const following: App.EdgeId | undefined = nextNode.edges.find((id: App.EdgeId) => id !== currentEdgeId);
    if (!following) break;
    current = nextId;
    edge = graph.edges[following];
  }
  return info;
}

/**
 * 交差点の信号・一時停止を調べる関数を作る (結果は交差点ごと・道ごとに覚えておく)
 * @param graph 交差点変換前の OSM グラフ
 */
export function createTrafficControlLookup(graph: App.OSMGraph) {
  const legCache = new Map<string, LegInfo>();
  const signalCache = new Map<App.NodeId, boolean>();

  const leg = (nodeId: App.NodeId, edgeId: App.EdgeId) => {
    const key = `${nodeId}|${edgeId}`;
    let info = legCache.get(key);
    if (!info) {
      info = walkLeg(graph, nodeId, edgeId);
      legCache.set(key, info);
    }
    return info;
  };

  /** 交差点そのものに信号があるか (交差点のノードか、近くの道の上) */
  const signalized = (nodeId: App.NodeId): boolean => {
    let result = signalCache.get(nodeId);
    if (result === undefined) {
      const node = graph.nodes[nodeId];
      result = node.control?.kind === "signals" || node.edges.some((edgeId) => leg(nodeId, edgeId).signalNear);
      signalCache.set(nodeId, result);
    }
    return result;
  };

  /**
   * 交差点 nodeId に fromEdgeId の道から入るとき、信号・一時停止で止まる可能性があるか
   * (信号は、同じ交差点の続きとみなす場合は数えない)
   */
  return (nodeId: App.NodeId, fromEdgeId: App.EdgeId): { signal: boolean; stop: boolean } => {
    const approach = leg(nodeId, fromEdgeId);
    const continuesSignalized = approach.nearJunction !== null && signalized(approach.nearJunction);
    const node = graph.nodes[nodeId];
    return {
      signal: signalized(nodeId) && !continuesSignalized,
      stop: node.control?.kind === "stop" || approach.stopOnApproach,
    };
  };
}
