/**
 * PLATEAU の建物で、交差点の見通し (視界スコア) を求める
 *
 * 交差点に進入する手前の地点から、ほかの道の先を見通せるかを、建物の断面 (plateau/index.ts の sliceAtHeight) との交差で判定する。
 * 見通せた視線の割合を、交差点の中の辺 (MapVCrossEdge) の視界スコア (曲がる角度から求めたもの) に掛ける。
 *
 * @ref ./plateau/README.md
 */

import { coordinateToMesh, type PlateauObstacleMap } from "./plateau";

/** 視線の始点: 交差点の中心から進入側の道を戻る距離 [m] (停止線付近の運転者の位置・仮の値) */
export const APPROACH_SETBACK_M = 5;
/** 視線の終点: 交差点の中心から、ほかの道の先へ進む距離 [m] (仮の値) */
export const SIGHT_DISTANCES_M: readonly number[] = [10, 20, 30];
/** 進入方向からこの角度 [度] 以内の道は、正面の道として視線の判定から外す (角の建物にさえぎられないため) */
export const STRAIGHT_AHEAD_DEG = 30;

const EARTH_RADIUS_M = 6371008.8;
/** 空間グリッドの 1 マスの大きさ [度] (約 30m) */
const GRID_DEG = 0.0003;

type Point = { x: number; y: number };
type IndexedObstacle = { xs: number[]; ys: number[]; minX: number; minY: number; maxX: number; maxY: number };

/**
 * 空間グリッドで、視線と交わる建物を高速に探せる形にした障害物の集合
 */
export class ObstacleIndex {
  private readonly grid = new Map<string, IndexedObstacle[]>();
  private readonly coveredMeshes: Set<string>;
  private readonly cosLat0: number;

  constructor(map: PlateauObstacleMap) {
    this.coveredMeshes = map.coveredMeshes;
    const lat0 = map.obstacles.length > 0 ? map.obstacles[0].ring[1] : 0;
    this.cosLat0 = Math.cos((lat0 * Math.PI) / 180);

    for (const { ring } of map.obstacles) {
      if (ring.length < 6) continue;
      const xs: number[] = [], ys: number[] = [];
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      for (let i = 0; i + 1 < ring.length; i += 2) {
        const p = this.toXY({ lng: ring[i], lat: ring[i + 1] });
        xs.push(p.x);
        ys.push(p.y);
        minLng = Math.min(minLng, ring[i]); maxLng = Math.max(maxLng, ring[i]);
        minLat = Math.min(minLat, ring[i + 1]); maxLat = Math.max(maxLat, ring[i + 1]);
      }
      const obstacle: IndexedObstacle = {
        xs, ys,
        minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys),
      };
      for (let i = Math.floor(minLat / GRID_DEG); i <= Math.floor(maxLat / GRID_DEG); i++) {
        for (let j = Math.floor(minLng / GRID_DEG); j <= Math.floor(maxLng / GRID_DEG); j++) {
          const key = `${i},${j}`;
          const list = this.grid.get(key);
          if (list) list.push(obstacle);
          else this.grid.set(key, [obstacle]);
        }
      }
    }
  }

  /** 平面座標 [m] (小さい範囲なので正距円筒の近似) */
  toXY(c: App.Coordinate): Point {
    return {
      x: ((c.lng * Math.PI) / 180) * this.cosLat0 * EARTH_RADIUS_M,
      y: ((c.lat * Math.PI) / 180) * EARTH_RADIUS_M,
    };
  }

  /** 平面座標 → 緯度経度 */
  toCoordinate(p: Point): App.Coordinate {
    return {
      lng: (p.x / (this.cosLat0 * EARTH_RADIUS_M)) * (180 / Math.PI),
      lat: (p.y / EARTH_RADIUS_M) * (180 / Math.PI),
    };
  }

  /** 建物の有無が分かる地点か (PLATEAU の建築物モデルを取得できたメッシュの中か) */
  isCovered(c: App.Coordinate): boolean {
    return this.coveredMeshes.has(coordinateToMesh(c.lat, c.lng));
  }

  /**
   * 視線 from → to が建物にさえぎられるか
   * ignoreInside の点を含む建物は無視する (地図のずれで道の上の点が建物の中に入った場合に、すべての視線がさえぎられないようにするため)
   */
  blocks(from: Point, to: Point, ignoreInside: readonly Point[] = []): boolean {
    const seen = new Set<IndexedObstacle>();
    const a = this.toCoordinate(from), b = this.toCoordinate(to);
    for (let i = Math.floor(Math.min(a.lat, b.lat) / GRID_DEG); i <= Math.floor(Math.max(a.lat, b.lat) / GRID_DEG); i++) {
      for (let j = Math.floor(Math.min(a.lng, b.lng) / GRID_DEG); j <= Math.floor(Math.max(a.lng, b.lng) / GRID_DEG); j++) {
        for (const obstacle of this.grid.get(`${i},${j}`) ?? []) {
          if (seen.has(obstacle)) continue;
          seen.add(obstacle);
          if (Math.max(from.x, to.x) < obstacle.minX || Math.min(from.x, to.x) > obstacle.maxX) continue;
          if (Math.max(from.y, to.y) < obstacle.minY || Math.min(from.y, to.y) > obstacle.maxY) continue;
          if (ignoreInside.some((p) => containsPoint(obstacle, p))) continue;
          if (containsPoint(obstacle, to) || crossesRing(obstacle, from, to)) return true;
        }
      }
    }
    return false;
  }
}

/** 点が多角形の内側にあるか (交差数判定) */
function containsPoint({ xs, ys }: IndexedObstacle, p: Point): boolean {
  let inside = false;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if ((ys[i] > p.y) !== (ys[j] > p.y) && p.x < ((xs[j] - xs[i]) * (p.y - ys[i])) / (ys[j] - ys[i]) + xs[i]) {
      inside = !inside;
    }
  }
  return inside;
}

/** 線分 a-b が多角形の辺と交わるか */
function crossesRing({ xs, ys }: IndexedObstacle, a: Point, b: Point): boolean {
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if (segmentsIntersect(a, b, { x: xs[j], y: ys[j] }, { x: xs[i], y: ys[i] })) return true;
  }
  return false;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function segmentsIntersect(p1: Point, p2: Point, q1: Point, q2: Point): boolean {
  const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/**
 * 交差点 (次数 3 以上のノード) に、それぞれの道から進入するときの見通しの良さ (0〜1) を求める
 *
 * キーは `${交差点のノード}_${進入側の隣接ノード}` (CrossConvert が作る MapVCrossNode の id と同じ)。
 * 建物の有無が分からない交差点 (PLATEAU の整備範囲外・未取得のメッシュ) は含めない。
 */
export function computeIntersectionVisibility(graph: App.OSMGraph, index: ObstacleIndex): Map<string, number> {
  const result = new Map<string, number>();
  for (const [nodeId, node] of Object.entries(graph.nodes)) {
    if (node.edges.length <= 2) continue;
    if (!index.isCovered(node.coordinate)) continue;

    const center = index.toXY(node.coordinate);
    // 交差点から各隣接ノードへの単位ベクトル (道の向き)
    const legs: { neighborId: App.NodeId; ux: number; uy: number }[] = [];
    for (const edgeId of node.edges) {
      const edge = graph.edges[edgeId];
      if (!edge) continue;
      const neighborId = edge.begin === nodeId ? edge.end : edge.begin;
      const neighbor = graph.nodes[neighborId];
      if (!neighbor) continue;
      const p = index.toXY(neighbor.coordinate);
      const length = Math.hypot(p.x - center.x, p.y - center.y);
      if (length === 0) continue;
      legs.push({ neighborId, ux: (p.x - center.x) / length, uy: (p.y - center.y) / length });
    }

    for (const approach of legs) {
      const eye = { x: center.x + approach.ux * APPROACH_SETBACK_M, y: center.y + approach.uy * APPROACH_SETBACK_M };
      let total = 0;
      let clear = 0;
      for (const leg of legs) {
        if (leg === approach) continue;
        // 進行方向 (-approach) と道の向きのなす角
        const cosAngle = -(approach.ux * leg.ux + approach.uy * leg.uy);
        if (cosAngle >= Math.cos((STRAIGHT_AHEAD_DEG * Math.PI) / 180)) continue;
        for (const distance of SIGHT_DISTANCES_M) {
          const target = { x: center.x + leg.ux * distance, y: center.y + leg.uy * distance };
          total++;
          if (!index.blocks(eye, target, [center, eye])) clear++;
        }
      }
      result.set(`${nodeId}_${approach.neighborId}`, total > 0 ? clear / total : 1);
    }
  }
  return result;
}

/**
 * 交差点の中の辺 (MapVCrossEdge) の視界スコアに見通しの良さを掛ける (graph を直接書き換える)
 * 辺はどちら向きにも通るので、両端 (2 つの進入方向) のうち悪い方を使う。両端とも分からない辺はそのままにする
 *
 * @returns 視界スコアを書き換えた辺の数
 */
export function applyIntersectionVisibility(
  graph: { edges: Record<string, App.MapVCrossEdge | App.OSMEdge | App.FoldedEdge | App.ComputedEdge> },
  visibility: ReadonlyMap<string, number>,
): number {
  let applied = 0;
  for (const edge of Object.values(graph.edges)) {
    if (edge.type !== "MapVCrossEdge") continue;
    const known = [visibility.get(edge.begin), visibility.get(edge.end)].filter((v): v is number => v !== undefined);
    if (known.length === 0) continue;
    edge.view_score *= Math.min(...known);
    applied++;
  }
  return applied;
}