import { addEdge, addNode } from "./utils/graph";
import { classifyTurn } from "./turn";
import { createTrafficControlLookup } from "./traffic_control";

/**
 * @brief OSM から取得したグラフに対して交差点変換を行う。
 * @param {App.OSMGraph} osmGraph
 * @returns {App.CrossConvertedGraph | Error} 交差点変換後のグラフ
 */
export function CrossConvert(osmGraph) {
  /** @type {App.CrossConvertedGraph} */
  let newGraph = {
    nodes: {},
    edges: {},
  };

  // 交差点ごと・入る道ごとの信号・一時停止を調べる (traffic_control.ts)
  const trafficControl = createTrafficControlLookup(osmGraph);

  const crossingNodes = new Set();
  for (const [nodeId, node] of Object.entries(osmGraph.nodes)) {
    if (node.edges.length <= 2) {
      addNode(newGraph, { ...node, edges: [] });
      continue;
    }

    crossingNodes.add(nodeId);

    const neighborNodes = node.edges.map(edgeId => {
      const edge = osmGraph.edges[edgeId];
      return edge.begin === nodeId ? edge.end : edge.begin;
    });
    const intersectionCoordinate = osmGraph.nodes[nodeId].coordinate;
    for (const neighborNodeId of neighborNodes) {
      const newNodeId = `${nodeId}_${neighborNodeId}`;
      addNode(newGraph, {
        type: "MapVCrossNode",
        id: newNodeId,
        coordinate: intersectionCoordinate,
        edges: [],
        group_nodes: neighborNodes,
      });
    }

    // 進入方向 i から退出方向 j への向き付きの辺を、すべての組 (i ≠ j) について作る。
    // A → B と B → A は別の辺にする (A → B が左折なら B → A は右折で、コストが違うため)
    for (let i = 0; i < neighborNodes.length; i++) {
      for (let j = 0; j < neighborNodes.length; j++) {
        if (i === j) continue;
        const newNodeId1 = `${nodeId}_${neighborNodes[i]}`;
        const newNodeId2 = `${nodeId}_${neighborNodes[j]}`;
        const { turn, angle } = classifyTurn(osmGraph, nodeId, node.edges[i], node.edges[j]);
        const { signal, stop } = trafficControl(nodeId, node.edges[i]);

        addEdge(newGraph, {
          type: "MapVCrossEdge",
          begin: newNodeId1,
          end: newNodeId2,
          id: `${newNodeId1}_${newNodeId2}`,
          // 見通し (PLATEAU) は後で掛ける (intersection_view.ts)。曲がる角度は turn で別に評価する
          view_score: 1.0,
          // 進入・退出エッジ側の direction (一方通行) でも制限される
          direction: "forward",
          turn,
          turn_angle: angle,
          signal,
          stop,
        });
      }
    }
  }

  for (const [edgeId, edge] of Object.entries(osmGraph.edges)) {
    const isBeginCrossing = crossingNodes.has(edge.begin);
    const isEndCrossing = crossingNodes.has(edge.end);

    const beginNodeId = isBeginCrossing ? `${edge.begin}_${edge.end}` : edge.begin;
    const endNodeId = isEndCrossing ? `${edge.end}_${edge.begin}` : edge.end;

    addEdge(newGraph, {
      ...edge,
      begin: beginNodeId,
      end: endNodeId,
    });
  }

  return newGraph;
}