import { CalculateCost } from "../../../lib/cost_calculator";
import { canTraverseBackward, canTraverseForward } from "../../../lib/utils/direction";
import { distanceOf } from "../../../lib/utils/haversine";
import { isKnownWidth, type RoadWidthLimit } from "../../../lib/road_width";
import type { ScoringProfile } from "../../../lib/mode_scoring";
import { travelTimeFactor, type SpeedProfile } from "./travel_speed";
import { PriorityQueue } from "../../../lib/utils/priorityQueue";
import { DEFAULT_TURN_PENALTY_SECONDS, secondsToCost, type TurnPenaltySeconds } from "../../../lib/turn";
import { avoidSeconds } from "../../../lib/avoid";

/**
 * エッジの長さ [m]。highwayCostFactor を指定した場合は、幅が分からない区間に highway 種別の倍率を掛けた「実質的な長さ」を返す
 * (幅が分かる区間は、幅員スコアで評価できるので倍率を掛けない)
 * speed に車系モードの想定速度を指定した場合は、所要時間に比例する「時間換算の距離」にする (travel_speed.ts の travelTimeFactor)
 */
function calculateEdgeLength(edge: App.ComputedEdge, highwayCostFactor?: Readonly<Record<string, number>>, speed?: SpeedProfile) {
  return edge.segments
    .map(x => {
      const widthUnknown = !isKnownWidth(x.width);
      const factor = widthUnknown ? (highwayCostFactor?.[x.highway] ?? 1) : 1;
      return distanceOf(x.begin_coordinate, x.end_coordinate) * factor * travelTimeFactor(speed, x);
    })
    .reduce((prev, acc) => acc + prev, 0);
}

/**
 * 交差点を 1 回通るときの基本のコスト (道のコストと同じ単位。徒歩・自転車は [m]、車系は 60km/h 換算の [m])。
 * 見通しが良い交差点はこの値だけになり、見通しが悪いほど高くなる。
 * これに「避けたいもの」(曲がる・信号・一時停止) の罰を足す
 */
export const INTERSECTION_BASE_COST = 10;

export function calculateEdgeCost(edge: App.ComputedEdge | App.MapVCrossEdge, params: App.SearchParameters, options: PathFindOptions = {}): number {
  if (edge.type === "MapVCrossEdge") {
    // 「避けたいもの」(曲がる・信号・一時停止) と、モードで自動にかける罰 (大型トラックの右折) は、
    // 速さ⇔安全のスライダー (λ) と関係なく足す (λ = 0 の最短距離のときも)
    const modeTurnPenalty = options.turnPenaltySeconds ?? DEFAULT_TURN_PENALTY_SECONDS;
    const avoidCost = secondsToCost(avoidSeconds(edge, params.avoid, modeTurnPenalty), options.speed);
    // λ = 0 (速さの端) は、それ以外は距離だけで比べるので、交差点そのもののコストは 0
    if (params.lambda <= 0) return avoidCost;
    // 交差点の辺は幅員・混在のスコアを持たないので、道とは別の式にする。
    // 見通し (PLATEAU) は安全の問題なので、λ で強さを変える
    return INTERSECTION_BASE_COST * (1 + params.lambda * (1 - edge.view_score)) + avoidCost;
  }

  // λ = 0 (速さ⇔安全のスライダーが速さの端) の道は、純粋に距離だけで比べる (最短距離の経路)。
  // 時間換算・道の種類の倍率は使わない
  if (params.lambda <= 0) {
    return calculateEdgeLength(edge);
  }

  let view_score = edge.view_score;
  let width_score = edge.width_score;
  let mix_score = edge.mix_score;
  let distance = calculateEdgeLength(edge, options.highwayCostFactor, options.speed);

  const lambda = params.lambda;
  const a1 = params.view_score_weight;
  const a2 = params.width_score_weight;
  const a3 = params.mix_score_weight;

  // 3 つのスコアはいずれも「高いほど安全」(0〜1)。
  // mix_score は名前に反して混在度ではなく分離度で、歩行者・自転車と分離されているほど高い
  // (cost_calculator.js の calculateMixScore: 高速道路 1.0、両側歩道 0.8、歩道なし 0.3)。
  // そのため重み付きで足し合わせ、score が高いほどコストが下がる。
  let score = a1 * view_score + a2 * width_score + a3 * mix_score;
  let cost = distance * (1 + lambda * (1 - score));

  if (cost < 0) {
    return 0;
  }
  return cost;
}

/** 探索のオプション */
export type PathFindOptions = {
  /** 一方通行を無視する (徒歩モード用) */
  ignoreOneway?: boolean;
  /**
   * highway 種別ごとのコストの倍率 (例: 車モードの track は 2 倍)。幅が分からない区間にだけ掛ける。
   * 通れるが、なるべく避けたい道 (抜け道には使わず、そこしか道が無いときだけ通る) に使う
   */
  highwayCostFactor?: Readonly<Record<string, number>>;
  /** 移動モードごとのスコアの定義 (mode_scoring.ts)。省略時は全モード共通の計算 */
  scoring?: ScoringProfile;
  /**
   * 想定速度 (travel_speed.ts)。車系モードを指定すると、距離の代わりに所要時間でコストを測る。
   * 省略時と速度一定のモード (徒歩・自転車) は距離のまま
   */
  speed?: SpeedProfile;
  /**
   * 通れる道の幅の下限 [m] (mode_profiles の minRoadWidth)。
   * 幅が既知の区間の最小値が下限未満の辺は通らない。幅が分からない辺は通れるものとして扱う。
   */
  minRoadWidth?: RoadWidthLimit;
  /** 交差点での曲がり方ごとの罰 [秒] (turn.ts)。省略時は DEFAULT_TURN_PENALTY_SECONDS */
  turnPenaltySeconds?: TurnPenaltySeconds;
};

function traversable(edge: App.SearchGraph["edges"][string], node: App.NodeId, options: PathFindOptions = {}) {
  if (options.ignoreOneway) {
    return edge.begin === node || edge.end === node;
  }
  return (
    (edge.begin === node && canTraverseForward(edge.direction)) ||
    (edge.end === node && canTraverseBackward(edge.direction))
  );
}

function getComputedNode(graph: App.SearchGraph, edge: App.SearchGraph["edges"][string], scoring?: ScoringProfile) {
  // 隣接エッジについて、 FoldedEdge の場合コスト計算を行う。
  // それ以外のエッジはそのまま使用する。

  if (edge.type === "FoldedEdge") {
    let new_edge = CalculateCost(edge, scoring);
    if (new_edge instanceof Error) {
      throw new Error(`Error calculating cost for edge ${edge.id}: ${new_edge.message}`);
    }
    graph.edges[new_edge.id] = new_edge;
    return new_edge;
  } else {
    return edge;
  }
}

/**
 * @brief 経路探索を行う
 * @param graph 探索対象のグラフ
 * @param begin 探索開始地点
 * @param endNodes 探索終了地点
 * @param options 探索のオプション (一方通行を無視するか など)
 * @returns 経路の辺リスト
 * @detail 単純な priority queue, dijkstra での探索を行う。
 */
export function pathFind(graph: App.SearchGraph, params: App.SearchParameters, begin: App.NodeId[], endNodes: App.NodeId[], options: PathFindOptions = {}): App.EdgeId[] {

  if (begin.length === 0 || endNodes.length === 0) {
    return [];
  }

  let endNodeSet = new Set(endNodes);
  let prevMap: Map<App.NodeId, App.EdgeId> = new Map();
  let nodeCostMap: Map<App.NodeId, number> = new Map();
  let edgeCostCache: Map<App.EdgeId, number> = new Map();

  const updateCost = (edgeId: App.EdgeId, nextNodeId: App.NodeId, cost: number) => {
    const prevCost = nodeCostMap.get(nextNodeId);
    if (prevCost === undefined || cost < prevCost) {
      nodeCostMap.set(nextNodeId, cost);
      prevMap.set(nextNodeId, edgeId);
      return true;
    }
    return false;
  }

  let queue = new PriorityQueue<[App.NodeId, number]>();
  for (const nodeId of begin) {
    queue.enqueue([nodeId, 0], 0);
    nodeCostMap.set(nodeId, 0);
  }

  while (!queue.isEmpty()) {
    let [currentNodeId, currentCost] = queue.dequeue()!;
    if (nodeCostMap.get(currentNodeId) !== currentCost) {
      continue;
    }
    let currentNode = graph.nodes[currentNodeId];

    if (endNodeSet.has(currentNodeId)) {
      let path: App.EdgeId[] = [];
      let nodeId = currentNodeId;
      while (prevMap.has(nodeId)) {
        const edgeId = prevMap.get(nodeId)!;
        path.push(edgeId);
        const edge = graph.edges[edgeId];
        nodeId = edge.begin === nodeId ? edge.end : edge.begin;
      }
      return path.reverse();
    }

    // 隣接ノードを探索
    for (const edgeId of currentNode.edges) {
      const edge = graph.edges[edgeId];
      if (!edge) continue;
      if (!traversable(edge, currentNodeId, options)) {
        continue;
      }

      const nextNodeId = edge.begin === currentNodeId ? edge.end : edge.begin;
      const computedEdge = getComputedNode(graph, edge, options.scoring);

      // 幅の下限より狭い既知の区間を含む辺は通らない (変換時に記録した最小幅で判定する)
      if (options.minRoadWidth && computedEdge.type === "ComputedEdge" && computedEdge.min_known_width !== null) {
        const required = computedEdge.direction === "both" ? options.minRoadWidth.twoWay : options.minRoadWidth.oneWay;
        if (computedEdge.min_known_width < required) continue;
      }

      const edgeCost = edgeCostCache.get(edge.id) ?? calculateEdgeCost(computedEdge, params, options);
      edgeCostCache.set(edge.id, edgeCost);

      const totalCost = currentCost + edgeCost;

      const updated = updateCost(edge.id, nextNodeId, totalCost);
      if (updated) {
        queue.enqueue([nextNodeId, totalCost], totalCost);
      }
    }
  }

  return [];
}