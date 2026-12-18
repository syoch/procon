/**
 * 探索した経路の辺・ノードを 1 つずつ、コンソールに表で出す (経路の中身を確かめるためのもの)
 *
 * 出す内容は走行順。道の辺 (ComputedEdge) は道路の種別・幅・3 つのスコアを、
<<<<<<< HEAD
 * 交差点の中の辺 (MapVCrossEdge) は視界スコアの内訳 (角度・PLATEAU) を出す。
 * 経路が長いと行数が多くなるので、pathFind.ts では Tracing が有効なとき (Tracing に残す) か、
 * 環境変数 PATH_DETAIL_LOG=1 のとき (コンソールにも表で出す) だけ呼ぶ。
=======
 * 交差点の中の辺 (MapVCrossEdge) は曲がり方と、進入方向からの見通し (PLATEAU) を出す。
 * 経路が長いと行数が多くなるので、pathFind.ts では環境変数 PATH_DETAIL_LOG=1 のときだけ呼ぶ。
>>>>>>> 8ffa62df3a42b9eb7e2fea72cc8a48aee0e896c8
 */

import { isKnownWidth } from "./road_width";
import { distanceOf } from "./utils/haversine";
import type { IntersectionViewParts } from "./path_scores";
import { TURN_LABELS } from "./turn";

export type PathEdgeRow = {
  順: number;
  辺ID: string;
  種類: "道" | "交差点";
  /** 走行順の始点ノード → 終点ノード */
  経路: string;
  種別: string | null;
  "長さ[m]": number | null;
  /** 幅が分かる区間の幅の平均 (OSM の width タグ、なければ国土地理院の代表値) */
  "幅[m]": number | null;
  /** 幅が分かる区間の数 / 区間の数 */
<<<<<<< HEAD
  幅判明: string | null;
  歩道: string | null;
  幅員: number | null;
  混在: number | null;
  "視界(カーブ)": number | null;
  "視界(角度)": number | null;
  "視界(PLATEAU)": number | null;
  "視界(合計)": number | null;
=======
  幅判明: string;
  歩道: string;
  幅員: number | string;
  混在: number | string;
  "視界(カーブ)": number | string;
  /** 交差点での曲がり方と角度 (左が正、右が負) */
  曲がり方: string;
  "視界(PLATEAU)": number | string;
  "視界(合計)": number | string;
>>>>>>> 8ffa62df3a42b9eb7e2fea72cc8a48aee0e896c8
  /** 探索で使ったこの辺のコスト (path_finder.ts の calculateEdgeCost) */
  コスト: number | null;
};

/** 辺の種類によっては持たない列 (値が無いときは null。表に出すときに「-」にする) */
type OptionalEdgeColumns = Omit<PathEdgeRow, "順" | "辺ID" | "種類" | "経路">;

const EMPTY_EDGE_COLUMNS: OptionalEdgeColumns = {
  種別: null, "長さ[m]": null, "幅[m]": null, 幅判明: null, 歩道: null,
  幅員: null, 混在: null, "視界(カーブ)": null, "視界(角度)": null, "視界(PLATEAU)": null, "視界(合計)": null, コスト: null,
};

export type PathNodeRow = {
  順: number;
  ノードID: string;
  種類: string;
  緯度: number | null;
  経度: number | null;
};

export type PathDetail = { edges: PathEdgeRow[]; nodes: PathNodeRow[] };

const round = (v: number, digits = 3) => Number(v.toFixed(digits));
/** 値の種類を出現順に並べる (null や空は「-」) */
const uniqueValues = (values: (string | null | undefined)[]) =>
  [...new Set(values.map((v) => (v ? v : "-")))].join("/");

/**
 * @param mapData 探索に使ったグラフ (経路の道の辺は探索中に ComputedEdge に置き換わっている)
 * @param pathEdges 経路の辺列
 * @param pathNodes 走行順のノード列 (pathToNodeIds の戻り値。pathEdges より 1 つ多い)
 * @param intersectionParts 交差点の中の辺ごとの曲がり方と見通し
 * @param edgeCost 辺のコスト (探索と同じパラメータで計算する関数)
 */
export function buildPathDetail(
  mapData: App.SearchGraph,
  pathEdges: App.EdgeId[],
  pathNodes: App.NodeId[],
  intersectionParts: ReadonlyMap<App.EdgeId, IntersectionViewParts>,
  edgeCost: (edge: App.ComputedEdge | App.MapVCrossEdge) => number,
): PathDetail {
  const edges: PathEdgeRow[] = pathEdges.map((id, i) => {
    const edge = mapData.edges[id];
    const route = `${pathNodes[i]} → ${pathNodes[i + 1]}`;
<<<<<<< HEAD
=======
    const empty = {
      種別: "-", "長さ[m]": "-", "幅[m]": "-", 幅判明: "-", 歩道: "-",
      幅員: "-", 混在: "-", "視界(カーブ)": "-", 曲がり方: "-", "視界(PLATEAU)": "-", "視界(合計)": "-", コスト: "-",
    } as const;
>>>>>>> 8ffa62df3a42b9eb7e2fea72cc8a48aee0e896c8

    if (edge?.type === "ComputedEdge") {
      const known = edge.segments.map((s) => s.width).filter(isKnownWidth);
      const length = edge.segments.reduce((sum, s) => sum + distanceOf(s.begin_coordinate, s.end_coordinate), 0);
      return {
        順: i + 1, 辺ID: id, 種類: "道", 経路: route, ...EMPTY_EDGE_COLUMNS,
        種別: uniqueValues(edge.segments.map((s) => s.highway)),
        "長さ[m]": round(length, 1),
        "幅[m]": known.length > 0 ? round(known.reduce((a, b) => a + b, 0) / known.length, 1) : null,
        幅判明: `${known.length}/${edge.segments.length}`,
        歩道: uniqueValues(edge.segments.map((s) => s.sidewalk)),
        幅員: round(edge.width_score),
        混在: round(edge.mix_score),
        "視界(カーブ)": round(edge.view_score),
        "視界(合計)": round(edge.view_score),
        コスト: round(edgeCost(edge), 1),
      };
    }
    if (edge?.type === "MapVCrossEdge") {
      const parts = intersectionParts.get(id);
      return {
<<<<<<< HEAD
        順: i + 1, 辺ID: id, 種類: "交差点", 経路: route, ...EMPTY_EDGE_COLUMNS,
        "視界(角度)": parts ? round(parts.angle) : null,
        "視界(PLATEAU)": parts?.plateau != null ? round(parts.plateau) : null,
=======
        順: i + 1, 辺ID: id, 種類: "交差点", 経路: route, ...empty,
        曲がり方: parts ? `${TURN_LABELS[parts.turn]} (${Math.round(parts.turnAngle)}°)` : "-",
        "視界(PLATEAU)": parts?.plateau != null ? round(parts.plateau) : "-",
>>>>>>> 8ffa62df3a42b9eb7e2fea72cc8a48aee0e896c8
        "視界(合計)": round(edge.view_score),
        コスト: round(edgeCost(edge), 1),
      };
    }
    // 探索した辺は必ず ComputedEdge か MapVCrossEdge になるはずだが、念のため
    return { 順: i + 1, 辺ID: id, 種類: "道", 経路: route, ...EMPTY_EDGE_COLUMNS, 種別: edge ? `(${edge.type})` : "(なし)" };
  });

  const nodes: PathNodeRow[] = pathNodes.map((id, i) => {
    const node = mapData.nodes[id];
    return {
      順: i + 1,
      ノードID: id,
      種類: node?.type ?? "(なし)",
      緯度: node ? round(node.coordinate.lat, 7) : null,
      経度: node ? round(node.coordinate.lng, 7) : null,
    };
  });

  return { edges, nodes };
}

/** 表に出すときだけ、値の無い列 (null) を「-」にする */
const forDisplay = <T extends object>(rows: T[]) =>
  rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? "-"])));

/** 経路の辺・ノードを表でコンソールに出す */
export function logPathDetail(detail: PathDetail): void {
  console.info(`経路の辺 (${detail.edges.length} 本、走行順):`);
  console.table(forDisplay(detail.edges));
  console.info(`経路のノード (${detail.nodes.length} 個、走行順):`);
<<<<<<< HEAD
  console.table(forDisplay(detail.nodes));
}

/**
 * Tracing (reqCtx.log) に残すための、1 行 1 件の文字列。
 * あとから /debug/trace で見返せるように、辺・ノードを 1 件ずつ JSON にする
 */
export function formatPathDetailLines(detail: PathDetail): string[] {
  return [
    `path-detail edges=${detail.edges.length} nodes=${detail.nodes.length}`,
    ...forDisplay(detail.edges).map((row) => `path-edge ${JSON.stringify(row)}`),
    ...forDisplay(detail.nodes).map((row) => `path-node ${JSON.stringify(row)}`),
  ];
}
=======
  console.table(detail.nodes);
}
>>>>>>> 8ffa62df3a42b9eb7e2fea72cc8a48aee0e896c8
