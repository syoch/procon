import { transientSplit } from '$lib/transient-split';
import { pathFind } from '$lib/path_finder';
import { largestComponentEdges } from '$lib/utils/graph';
import { MODE_PROFILES } from '$lib/mode_profiles';
import type { ModeId, ModeProfile } from '$lib/mode_rules';
import { collectRoadJunctions, detectSharpTurnsOnPath } from '$lib/sharp_turn';
import { CrossConvert } from '$lib/cross_transform';
import { transformOSMMapToOSMGraph } from '$lib/osm/graph';
import { fold2DegreeEdges } from '$lib/fold2degree';

import { requireOSMData } from '$lib/osm';
import { cacheManager } from '$lib/osm/fs-cache-manager';
import { overpassFetcher } from '$lib/osm/osm-fetcher';
import { trimOSMDataByMode, trimOSMDataByWayHighway } from '$lib/osm/osm-data';
import { distanceOf } from '$lib/utils/haversine';
import { travelTimeSeconds } from '$lib/travel_speed';
import { applyGsiWidths, GsiRoadIndex, measureSegmentsWidthCoverage, removeNarrowEdges } from '$lib/road_width';
import type { GsiRoadSegment } from '$lib/gsi/parse';
import { GSI_FETCH_BUDGET_MS, MAX_GSI_TILES, requireGsiRoadSegmentsForTiles, tileKey, tilesAlongPath, type GsiTile } from '$lib/gsi';
import { gsiCacheManager } from '$lib/gsi/fs-cache-manager';
import { fetchGsiRoadTile } from '$lib/gsi/gsi-fetcher';
import { meshesAlongPath, MAX_PLATEAU_MESHES, PLATEAU_FETCH_BUDGET_MS, requirePlateauObstacles, VIEW_HEIGHT_M, type PlateauObstacleMap } from '$lib/plateau';
import { plateauCacheManager } from '$lib/plateau/fs-cache-manager';
import { fetchPlateauMesh, isPlateauEnabled } from '$lib/plateau/plateau-fetcher';
import { applyIntersectionVisibility, computeIntersectionVisibility, ObstacleIndex } from '$lib/intersection_view';
import type { RequestContext } from '$lib/tracing/requestContext';
import { getBoundaryBox } from '$lib/osm/path-boundary';
import type { PathFindResult } from '$lib/api/path-find';

/**
 * 経路の辺列から、始点を含むノード列を走行順に復元する。
 * pathToCoordinates と同じ走査を行う。
 */
export function pathToNodeIds(mapData: App.SearchGraph, edgeIds: App.EdgeId[], begin: App.NodeId): App.NodeId[] {
    let current: App.NodeId = begin;
    const res: App.NodeId[] = [];
    res.push(begin);

    for (const edgeId of edgeIds) {
        const edge = mapData.edges[edgeId];
        const reversed = current === edge.end;
        const nextNodeId = reversed ? edge.begin : edge.end;

        res.push(nextNodeId);
        current = nextNodeId;
    }
    return res;
}

/**
 * 経路が通過した交差点の数を数える。
 *
 * CrossConvert は次数 3 以上の交差点 X を、隣接ノードごとに 1 つずつの
 * MapVCrossNode（X_{隣接}）を作り、それらの完全グラフで置き換える。
 * そのため X に入ってから出るまでのあいだに、必ず 2 つの MapVCrossNode を通る。
 * 物理的な交差点 1 個あたりの MapVCrossNode 数は 2 なので、
 * 2 で割ったものが交差点数になる。
 *
 * @param pathNodes 走行順のノード列（pathToNodeIds の戻り値）
 */
export function countPassedIntersections(mapData: App.SearchGraph, pathNodes: App.NodeId[]): number {
    const crossNodeCount = pathNodes.filter((id) => mapData.nodes[id]?.type === "MapVCrossNode").length;
    return Math.floor(crossNodeCount / 2);
}

export function pathToCoordinates(mapData: App.SearchGraph, edgeIds: App.EdgeId[], begin: App.NodeId): App.Coordinate[] {
    let current: App.NodeId = begin;
    if (!mapData.nodes[begin]) {
        throw new Error(`Node ${begin} not found in mapData`);
    }

    const res: App.Coordinate[] = [];
    res.push(mapData.nodes[begin].coordinate);

    for (const edgeId of edgeIds) {
        const edge = mapData.edges[edgeId];
        const reversed = current === edge.end;
        const nextNodeId = reversed ? edge.begin : edge.end;

        if (!mapData.nodes[nextNodeId]) {
            throw new Error(`Node ${nextNodeId} not found in mapData`);
        }
        if (edge.begin !== current && edge.end !== current) {
            throw new Error(`Edge ${edgeId} does not connect to current node ${current}`);
        }

        if (edge.type === "MapVCrossEdge") {
            res.push(mapData.nodes[nextNodeId].coordinate);
        } else {
            for (const segment of reversed ? [...edge.segments].reverse() : edge.segments) {
                res.push(reversed ? segment.begin_coordinate : segment.end_coordinate);
            }
        }
        current = nextNodeId;
    }
    return res;
}

function calcTotalDistance(path: App.Coordinate[]) {
    if (path.length === 0)
        return 0;

    let current = path[0];
    let distance = 0;
    for (let i = 1; i < path.length; i++) {
        const nextPoint = path[i];
        const subDistance = distanceOf(current, nextPoint);

        distance += subDistance;
        current = nextPoint;
    }

    return distance;
}

/**
 * 指定されたエッジの実際の距離（セグメントがある場合はその総和）を測定する関数
 */
function getEdgeDistance(
    mapData: App.SearchGraph,
    edge: App.SearchGraph['edges'][App.EdgeId],
    reversed: boolean,
    current: App.NodeId,
    nextNodeId: App.NodeId,
): number {
    let segmentDist = 0;

    if ("segments" in edge && edge.segments.length > 0) {
        let prevCoord = mapData.nodes[reversed ? edge.end : edge.begin].coordinate;
        const segments = reversed ? [...edge.segments].reverse() : edge.segments;

        for (const seg of segments) {
            const targetCoord = reversed ? seg.begin_coordinate : seg.end_coordinate;
            segmentDist += distanceOf(prevCoord, targetCoord);
            prevCoord = targetCoord;
        }

        const endCoord = mapData.nodes[nextNodeId].coordinate;
        segmentDist += distanceOf(prevCoord, endCoord);
    } else {
        const beginCoord = mapData.nodes[current].coordinate;
        const endCoord = mapData.nodes[nextNodeId].coordinate;
        segmentDist = distanceOf(beginCoord, endCoord);
    }

    return segmentDist;
}

/** 辺の進行方向の向き。start は辺に入った直後、end は辺から出る直前の向き */
type EdgeVectors = {
    start: { x: number; y: number };
    end: { x: number; y: number };
    /** ほぼ長さがゼロの辺 (交差点の中の辺) かどうか */
    isZero: boolean;
};

/**
 * 進行方向に沿った、辺の入口側と出口側の向きを求める。
 * 道は折れ線 (segments) なので、両端のノードを結ぶ直線 (弦) は、交差点での実際の向きとずれる。
 * そのため、入口側は最初の区間、出口側は最後の区間の向きを使う。
 */
function getEdgeVectors(
    mapData: App.SearchGraph,
    edge: App.SearchGraph['edges'][App.EdgeId],
    reversed: boolean,
    current: App.NodeId,
    nextNodeId: App.NodeId,
): EdgeVectors {
    const EPS = 0.000001; // ほぼ長さがゼロとみなす長さ (度)
    const isLong = (v: { x: number; y: number }) => Math.sqrt(v.x * v.x + v.y * v.y) >= EPS;

    const from = mapData.nodes[current].coordinate;
    const to = mapData.nodes[nextNodeId].coordinate;
    const chord = { x: to.lng - from.lng, y: to.lat - from.lat };

    if (!("segments" in edge) || edge.segments.length === 0) {
        return { start: chord, end: chord, isZero: !isLong(chord) };
    }

    // 進行方向に並べた各区間の向き (長さがゼロの区間は除く)
    const segments = reversed ? [...edge.segments].reverse() : edge.segments;
    const dirs = segments
        .map((seg) =>
            reversed
                ? { x: seg.begin_coordinate.lng - seg.end_coordinate.lng, y: seg.begin_coordinate.lat - seg.end_coordinate.lat }
                : { x: seg.end_coordinate.lng - seg.begin_coordinate.lng, y: seg.end_coordinate.lat - seg.begin_coordinate.lat },
        )
        .filter(isLong);
    if (dirs.length === 0) {
        return { start: chord, end: chord, isZero: true };
    }
    return { start: dirs[0], end: dirs[dirs.length - 1], isZero: false };
}

function getVectorAngle(
    v1: { x: number; y: number },
    v2: { x: number; y: number },
): number {
    const dot = v1.x * v2.x + v1.y * v2.y;
    const len1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
    const len2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);
    if (len1 === 0 || len2 === 0) return 0;

    let cosTheta = dot / (len1 * len2);
    cosTheta = Math.max(-1, Math.min(1, cosTheta));
    return (Math.acos(cosTheta) * 180) / Math.PI;
}

function getCrossProduct2D(
    v1: { x: number; y: number },
    v2: { x: number; y: number },
): number {
    return v1.x * v2.y - v1.y * v2.x;
}

/**
 * キャッシュされたベクトルの中から、長さが十分にある手前の有効なベクトルを探す関数
 */
function getValidPrevVector(
    vectorCache: EdgeVectors[],
    currentIndex: number,
) {
    let k = currentIndex - 1;
    while (k >= 0) {
        if (!vectorCache[k].isZero) {
            return vectorCache[k];
        }
        k--;
    }
    return null;
}

/**
 * キャッシュされたベクトルの中から、長さが十分にある先の有効なベクトルを探す関数
 */
function getValidNextVector(
    vectorCache: EdgeVectors[],
    currentIndex: number,
) {
    let k = currentIndex;
    while (k < vectorCache.length) {
        if (!vectorCache[k].isZero) {
            return vectorCache[k];
        }
        k++;
    }
    return null;
}

/**
 * 修正版：交差点での右折・左折・直進を判定する関数（キャッシュを使用）
 */
function judgeTurnTypeWithCache(
    vectorCache: EdgeVectors[],
    currentIndex: number,
): "straight" | "left" | "right" | "uturn" {
    const prev = getValidPrevVector(vectorCache, currentIndex);
    const next = getValidNextVector(vectorCache, currentIndex);

    if (!prev || !next) {
        return "straight";
    }

    // 交差点に入る直前の向き (入る辺の最後の区間) と、出た直後の向き (出る辺の最初の区間)
    const vIn = prev.end;
    const vOut = next.start;

    const angle = getVectorAngle(vIn, vOut);
    const cross = getCrossProduct2D(vIn, vOut);

    // 1. まず直進（20度未満）を弾く
    if (angle < 20) {
        return "straight";
    }
    // 2. 次にUターン（160度以上）を弾く
    else if (angle > 160) {
        return "uturn";
    }

    // 3. 残ったもの（20度〜160度）は外積で右左折判定
    if (cross > 0) {
        return "left";
    } else {
        return "right";
    }
}

/**
 * 進行方向で見て、辺の最後の区間 (交差点の直前に走っている道) のタグ (道路名など)。
 * 区間がない辺 (交差点の中の辺) は null
 */
function getRoadTags(edge: App.SearchGraph['edges'][App.EdgeId], reversed: boolean): Record<string, string> | null {
    if (!("segments" in edge) || edge.segments.length === 0) return null;
    const segments = reversed ? [...edge.segments].reverse() : edge.segments;
    return segments[segments.length - 1].tags ?? null;
}

/** buildInformationGraph の内部の作業用タグ (API には出さない) */
type EdgeKind = "segments" | "turn";

export function getCrossingRoadName(mapData: App.SearchGraph, edge: App.MapVCrossEdge): string | null {
    const intersectionNode = mapData.nodes[edge.begin];
    if (intersectionNode.type !== "MapVCrossNode") {
        throw new Error("MapVCrossEdge の始点は MapVCrossNode であるはずです");
    }

    // 進入元（自分が走ってきた道路）の名前を取得する
    const entryRoadEdge = intersectionNode.edges
        .map(edgeId => mapData.edges[edgeId])
        .find(e => e.type !== "MapVCrossEdge");

    let entryRoadName: string | null = null;
    if (entryRoadEdge) {
        const tagsIndex = entryRoadEdge.begin === edge.begin ? 0 : entryRoadEdge.segments.length - 1;
        // ★ 修正1: tags?.name とすることで tags が undefined でもエラーにならない
        entryRoadName = entryRoadEdge.segments[tagsIndex].tags?.name ?? null;
    }
    // ------------------------------------------------------------

    const groupNodes = intersectionNode.edges
        .map(edgeId => mapData.edges[edgeId])
        .filter(internalEdge => internalEdge.type === "MapVCrossEdge")
        // 交差点内で edge.begin, edge.end のどちらでもないノードに絞って Id をリストする
        .map(internalEdge => internalEdge.begin === edge.begin ? internalEdge.end : internalEdge.begin)
        .filter(nodeId => nodeId !== edge.end);

    if (groupNodes.length < 1) {
        return null;
    }

    const crossingEdgeName = groupNodes
        .map(vCrossNodeId => {
            const neighborEdge = mapData.nodes[vCrossNodeId].edges
                .map(neighborEdgeId => mapData.edges[neighborEdgeId])
                .find(neighborEdge => neighborEdge.type !== "MapVCrossEdge");

            if (neighborEdge === undefined) return undefined;

            const tagsIndex = neighborEdge.begin === vCrossNodeId ? 0 : neighborEdge.segments.length - 1;
            // ★ 修正2: こちらも tags?.name にしてエラーを防ぎ、無ければ null にする
            return neighborEdge.segments[tagsIndex].tags?.name ?? null;
        })
        // ★ 修正3: name が undefined や null ではなく、かつ進入元と違うものを探す
        .find(name => name != null && name !== entryRoadName);

    if (crossingEdgeName === undefined || crossingEdgeName === null) {
        return null;
    }

    return crossingEdgeName;
}

export function buildInformationGraph(
    mapData: App.SearchGraph,
    edgeIds: App.EdgeId[],
    beginNodeId: App.NodeId,
): App.InformationGraph {
    let current: App.NodeId = beginNodeId;
    if (!mapData.nodes[beginNodeId]) {
        throw new Error(`Node ${beginNodeId} not found in mapData`);
    }

    const graphData: App.InformationGraph = {
        type: [],
        distance: [],
        tags: [],
        crossingRoadNames: [],
    };

    graphData.type.push("start");
    graphData.distance.push(0);
    graphData.tags.push(null);
    graphData.crossingRoadNames.push(null);

    //1. 各エッジを通ったときの「進行方向のベクトル」を全エッジ分あらかじめ記録するキャッシュ
    const vectorCache: EdgeVectors[] = [];
    const stepDataList: { edgeType: EdgeKind; dist: number; tags: Record<string, string> | null, crossingRoadName: string | null }[] = [];

    for (let i = 0; i < edgeIds.length; i++) {
        const edgeId = edgeIds[i];
        const edge = mapData.edges[edgeId];
        const reversed = current === edge.end;
        const nextNodeId = reversed ? edge.begin : edge.end;

        if (!mapData.nodes[nextNodeId]) {
            throw new Error(`Node ${nextNodeId} not found in mapData`);
        }

        //2. 進行方向のベクトルを作る (入口側・出口側の向きは、辺の折れ線の区間から求める)
        vectorCache.push(getEdgeVectors(mapData, edge, reversed, current, nextNodeId));

        const dist = getEdgeDistance(mapData, edge, reversed, current, nextNodeId);

        // 交差点の中の辺 (長さ 0 の MapVCrossEdge) は、交差点 1 個につき 1 本。ここを判定位置とする
        const edgeType: EdgeKind = edge.type === "MapVCrossEdge" ? "turn" : "segments";

        const crossingRoadName = edge.type === "MapVCrossEdge" ? getCrossingRoadName(mapData, edge) : null;

        stepDataList.push({ edgeType, dist, tags: getRoadTags(edge, reversed), crossingRoadName });

        current = nextNodeId;
    }

    //3. キャッシュされたベクトルを使って、交差点の辺の部分で角度・左右判定を行う
    for (let i = 0; i < stepDataList.length; i++) {
        const step = stepDataList[i];

        if (step.edgeType === "turn") {
            graphData.type.push(judgeTurnTypeWithCache(vectorCache, i));
            graphData.distance.push(0);
            graphData.tags.push(null);
            graphData.crossingRoadNames.push(step.crossingRoadName);
        } else {
            graphData.type.push("segments");
            graphData.distance.push(step.dist);
            graphData.tags.push(step.tags && step.tags.name ? { name: step.tags.name } : null);
            graphData.crossingRoadNames.push(null);
        }
    }

    graphData.type.push("finish");
    graphData.distance.push(0);
    graphData.tags.push(null);
    graphData.crossingRoadNames.push(null);

    return graphData;
}

/**
 * 始点・終点を道に吸着したときに許すずれの上限 [m]
 * これより遠い道にしか吸着できない場合は、間違った場所への経路を黙って返さないように「到達できない」とする (仮の値)
 */
export const MAX_SNAP_DISTANCE_M = 200;

/**
 * @param wayHighway 通行できる highway 種別 (mode を指定した場合は使わない)
 * @param mode 移動モード。指定した場合、通行可否・一方通行の扱いは mode_rules.ts のルールで決まる
 */
export async function doPathFind(
    reqCtx: RequestContext,
    begin: App.Coordinate,
    end: App.Coordinate,
    parameters: App.SearchParameters,
    wayHighway: string[],
    mode?: ModeId,
): Promise<PathFindResult> {
    if (!begin || !end) {
        throw new Error("始点と終点を指定してください");
    }

    const bbox = getBoundaryBox(begin, end);
    const rawOsmData = await requireOSMData(reqCtx, bbox, cacheManager, overpassFetcher);
    const profile = mode ? MODE_PROFILES[mode] : undefined;
    // mode 指定時はモードのルールで、未指定時は従来どおり highway 種別だけで絞り込む
    const osmData = profile
        ? reqCtx.measure("trim", () => trimOSMDataByMode(rawOsmData, profile))
        : reqCtx.measure("trim", () => trimOSMDataByWayHighway(rawOsmData, wayHighway));
    // 幅員で道を除去しないモードでは、地図グラフと交差点変換を 1 回だけ作ってパス間で共有する。
    // 交差点変換は座標と次数にだけ依存し、幅員では変わらない。
    // 幅員の補完は、タイルが増えるとより近い区間が見つかって幅が変わりうる。
    // そのため共有する場合もパスごとに OSM の値へ戻してから補完し直す (searchWithWidths)。
    // 大型トラックは removeNarrowEdges を交差点変換より先に掛ける必要があるため、ループの中で作り直す。
    let osmGraph: App.OSMGraph | undefined;
    let crossGraph: App.CrossConvertedGraph | undefined;
    if (profile?.minRoadWidth === undefined) {
        const graph = reqCtx.measure("transform", () => transformOSMMapToOSMGraph(osmData));
        const converted = reqCtx.measure("crossConvert", () => CrossConvert(graph));
        if (converted instanceof Error) {
            throw converted;
        }
        osmGraph = graph;
        crossGraph = converted;
    }

    // 国土地理院の幅員は、探索範囲全体ではなく経路の周りのタイルだけ使う (長い経路でタイル数の上限を超えないようにするため)。
    // 1. 始点・終点の周りのタイルで探索する
    // 2. 見つかった経路の周りのタイルを足して、もう一度探索する (経路が変わったら、その周りのタイルも足して繰り返す)
    // 使うタイルは経路だけで決まり、キャッシュの有無には左右されない (取得に失敗したタイルを除く)
    // 制約: 探索は MAX_GSI_PASSES 回で打ち切るため、最後の探索で経路が変わった場合、その経路の一部は
    // 幅員のタイルを取得していない区間を通る (幅不明の道は removeNarrowEdges で残るので、大型トラックでは狭い道を通りうる)。
    // そのときは警告を出し、応答の widthCoverage (経路の区間のうち幅が分かる割合) が下がることで観測できる
    const startedAt = Date.now();
    const tiles = new Map<string, GsiTile>();
    const addTiles = (list: GsiTile[]) => list.forEach((tile) => tiles.set(tileKey(tile), tile));
    addTiles(reqCtx.measure("tilesAlong", () => tilesAlongPath([begin])));
    addTiles(reqCtx.measure("tilesAlong", () => tilesAlongPath([end])));
    const deadline = Date.now() + GSI_FETCH_BUDGET_MS;
    // PLATEAU の建物 (交差点の見通し) も同じように、経路が通る 3 次メッシュだけを取得する
    const plateauEnabled = isPlateauEnabled();
    const meshes = new Set<string>(plateauEnabled ? [...meshesAlongPath([begin]), ...meshesAlongPath([end])] : []);
    const plateauDeadline = Date.now() + PLATEAU_FETCH_BUDGET_MS;

    let result: PathFindResult;
    let pass = 1;
    for (; ; pass++) {
        const [gsiSegments, obstacles] = await Promise.all([
            reqCtx.measureAsync("gsiFetch", () =>
                requireGsiRoadSegmentsForTiles([...tiles.values()], gsiCacheManager, fetchGsiRoadTile, {
                    budgetMs: Math.max(0, deadline - Date.now()),
                }),
            ),
            plateauEnabled
                ? reqCtx.measureAsync("plateauFetch", () =>
                    requirePlateauObstacles([...meshes], plateauCacheManager, fetchPlateauMesh, {
                        heightM: VIEW_HEIGHT_M,
                        budgetMs: Math.max(0, plateauDeadline - Date.now()),
                    }),
                )
                : Promise.resolve(null),
        ]);
        result = searchWithWidths(reqCtx, { begin, end, parameters, profile, osmGraph, crossGraph, osmData, rawOsmData, bbox }, gsiSegments, obstacles);
        if (!result.found) break;

        const coords = result.coords;
        const newTiles = reqCtx
            .measure("tilesAlong", () => tilesAlongPath(coords))
            .filter((tile) => !tiles.has(tileKey(tile)));
        const newMeshes = plateauEnabled ? meshesAlongPath(coords).filter((mesh) => !meshes.has(mesh)) : [];
        const meshesFit = meshes.size + newMeshes.length <= MAX_PLATEAU_MESHES;
        if (newMeshes.length > 0 && !meshesFit) {
            console.warn(`PLATEAU のメッシュが上限 ${MAX_PLATEAU_MESHES} 枚を超えるため、経路の一部は建物なしで探索します`);
        }
        const addableMeshes = meshesFit ? newMeshes : [];
        if (newTiles.length === 0 && addableMeshes.length === 0) break;
        if (pass >= MAX_GSI_PASSES) {
            console.warn(
                `探索を ${MAX_GSI_PASSES} 回で打ち切ったため、経路の一部 (タイル ${newTiles.length} 枚分) は幅員なしで探索しています`,
            );
            break;
        }
        if (tiles.size + newTiles.length > MAX_GSI_TILES) {
            console.warn(`国土地理院タイルが上限 ${MAX_GSI_TILES} 枚を超えるため、経路の一部は幅員なしで探索します`);
            break;
        }
        addTiles(newTiles);
        addableMeshes.forEach((mesh) => meshes.add(mesh));
    }

    if (result.found) {
        const { ratio, known, total } = result.widthCoverage;
        console.info(
            `幅員データの網羅率 (経路): ${ratio === null ? "-" : (ratio * 100).toFixed(1) + "%"} (${known}/${total} 区間、タイル ${tiles.size} 枚、PLATEAU メッシュ ${meshes.size} 枚、探索 ${pass} 回、${Date.now() - startedAt}ms)`,
        );
    }
    return result;
}

/**
 * 経路の周りのタイルを取り直して探索し直す回数の上限 (1 回目を含む・仮の値)
 * 1 回目は始点・終点の周りだけ、2 回目で経路の周り、3 回目で経路が変わった分を補う
 *
 * 3 で十分と考える理由:
 * - 1 → 2 回目で経路の形はほぼ決まる。幅員で変わるのは狭い道を避ける数十〜数百 m の区間 (大型トラックの除去・スコアの差) で、
 *   その区間は 2 回目のタイル (経路 ±1 タイル ≒ ±500m) の内側に収まることが多い
 * - 3 回目はその「ずれ」の分を補う。3 回目でも足りない場合は警告を出す (経路のほとんどは幅員つきで探索済み)
 * 回数を減らす・増やすときの目安:
 * - 1 回ごとにグラフ構築と経路探索をやり直すので、探索の時間はおおむね回数に比例する (ログの ms で確認できる)
 * - 使うタイルは全部の回を通して MAX_GSI_TILES (1024 枚) まで。メモリのキャッシュ (gsi/fs-cache-manager.ts の
 *   MAX_MEMORY_TILES = 2048 枚) はその 2 倍なので、回数を増やしても 1 回の検索で触れるタイルはメモリに収まる
 */
export const MAX_GSI_PASSES = 3;

type SearchContext = {
    begin: App.Coordinate;
    end: App.Coordinate;
    parameters: App.SearchParameters;
    profile: ModeProfile | undefined;
    /**
     * モードで絞り込んだ地図データから作ったグラフ。
     * 幅員で道を除去するモード (大型トラック) はループの中で作り直すため undefined になる。
     * 幅員の補完をやり直すときの OSM の値の出どころでもある (パス間で共有しても壊さない)。
     */
    osmGraph: App.OSMGraph | undefined;
    /**
     * 交差点変換済みのグラフ。
     * 幅員で道を除去するモード (大型トラック) はループの中で作るため undefined になる。
     * それ以外のモードは 1 回だけ作ってパス間で共有する。
     */
    crossGraph: App.CrossConvertedGraph | undefined;
    /** モードで絞り込んだ地図データ (大型トラックのグラフをループの中で作り直すのに使う) */
    osmData: App.OSMData;
    /** 絞り込む前の地図データ (急カーブの交差点の判定に使う) */
    rawOsmData: App.OSMData;
    bbox: ReturnType<typeof getBoundaryBox>;
};

/**
 * 国土地理院の幅員を補い、PLATEAU の建物で交差点の視界スコアを補った地図で 1 回探索する
 * (幅員の補完・狭い道の除去でグラフを書き換えるため、毎回 osmData からグラフを作り直す)
 *
 * @param obstacles 指定の高さで切り出した建物 (null なら交差点の見通しを使わない)
 */
function searchWithWidths(
    reqCtx: RequestContext,
    { begin, end, parameters, profile, crossGraph: sharedCrossGraph, osmGraph, osmData, rawOsmData, bbox }: SearchContext,
    gsiSegments: GsiRoadSegment[],
    obstacles: PlateauObstacleMap | null = null,
): PathFindResult {
    let crossGraph: App.CrossConvertedGraph;
    let viewOsmGraph: App.OSMGraph;
    if (sharedCrossGraph && osmGraph) {
        // 前のパスで補完した幅員を OSM の値に戻す (幅員で道は除去しないので、トポロジは変わらない)
        for (const edge of Object.values(sharedCrossGraph.edges)) {
            if (edge.type === "MapVCrossEdge") {
                continue;
            }
            edge.width = osmGraph.edges[edge.id]?.width ?? null;
        }
        // 現在のタイル集合で幅員を補完し直す (単調に埋めるのではなく、毎回この時点の最良の対応を採る)
        reqCtx.measure("gsiWidths", () => applyGsiWidths(sharedCrossGraph, new GsiRoadIndex(gsiSegments)));
        crossGraph = sharedCrossGraph;
        viewOsmGraph = osmGraph;
    } else {
        // 大型トラックは幅員で道を除去するので、幅員を入れてから交差点変換する (毎パス作り直す)
        const graph = reqCtx.measure("transform", () => transformOSMMapToOSMGraph(osmData));
        // 国土地理院の幅員区分で、幅が分からない車道の幅を補う (取得できなかったタイルは幅なしのまま続行する)
        reqCtx.measure("gsiWidths", () => applyGsiWidths(graph, new GsiRoadIndex(gsiSegments)));
        // 大型トラックなど、幅の下限があるモードでは狭すぎる道を取り除く (幅が分からない道は残す)
        const minRoadWidth = profile?.minRoadWidth;
        if (minRoadWidth) {
            reqCtx.measure("narrowEdges", () => removeNarrowEdges(graph, minRoadWidth));
        }
        const converted = reqCtx.measure("crossConvert", () => CrossConvert(graph));
        if (converted instanceof Error) {
            throw converted;
        }
        crossGraph = converted;
        viewOsmGraph = graph;
    }

    // 交差点の見通しを視界スコアに掛ける (建物の有無が分からない交差点はそのまま)
    if (obstacles && obstacles.coveredMeshes.size > 0) {
        const visibility = reqCtx.measure("intersectionView", () => computeIntersectionVisibility(viewOsmGraph, new ObstacleIndex(obstacles)));
        const applied = reqCtx.measure("applyView", () => applyIntersectionVisibility(crossGraph, visibility));
        reqCtx.log(`plateau-view height=${obstacles.heightM} obstacles=${obstacles.obstacles.length} meshes=${obstacles.coveredMeshes.size} approaches=${visibility.size} crossEdges=${applied}`);
    }
    const mapData = reqCtx.measure("fold2deg", () => fold2DegreeEdges(crossGraph));
    if (mapData instanceof Error) {
        throw mapData;
    }
    if (Object.keys(mapData.edges).length === 0) {
        throw new Error("地図データを読み込み中です。少し待って再度お試しください");
    }

    // 孤立した小さな道路網 (敷地内の道など) に吸着すると経路が見つからないため、
    // 最大連結成分のエッジだけを吸着の候補にする
    const mainEdges = reqCtx.measure("component", () => largestComponentEdges(mapData));
    const { beginNodeId, endNodeId } = reqCtx.measure("split", () => ({
        beginNodeId: transientSplit(mapData, begin, mainEdges),
        endNodeId: transientSplit(mapData, end, mainEdges),
    }));

    // 吸着先が遠すぎる場合 (近くの道が道路網から切り離されている場合など) は、間違った経路を返さず「到達できない」とする
    const snapDistance = {
        begin: distanceOf(begin, mapData.nodes[beginNodeId].coordinate),
        end: distanceOf(end, mapData.nodes[endNodeId].coordinate),
    };
    if (snapDistance.begin > MAX_SNAP_DISTANCE_M) {
        return {
            found: false,
            reason: "BEGIN_UNREACHABLE",
            message: `出発地の近く (${MAX_SNAP_DISTANCE_M}m 以内) に、このモードで通れる道が見つかりません`,
        };
    }
    if (snapDistance.end > MAX_SNAP_DISTANCE_M) {
        return {
            found: false,
            reason: "END_UNREACHABLE",
            message: `目的地の近く (${MAX_SNAP_DISTANCE_M}m 以内) に、このモードで通れる道が見つかりません`,
        };
    }

    const searchOptions = {
        ignoreOneway: profile?.ignoreOneway,
        highwayCostFactor: profile?.highwayCostFactor,
        scoring: profile?.scoring,
        speed: profile?.speed,
    };
    const pathEdges = reqCtx.measure("pathFind", () => pathFind(mapData, parameters, [beginNodeId], [endNodeId], searchOptions));
    if (pathEdges.length <= 0) {
        return {
            found: false,
            reason: "NO_ROUTE",
            message: "経路が見つかりませんでした。",
        };
    }
    const pathCoords = pathToCoordinates(mapData, pathEdges, beginNodeId);
    const pathNodes = pathToNodeIds(mapData, pathEdges, beginNodeId);
    const infoGraph = buildInformationGraph(mapData, pathEdges, beginNodeId);

    // 急カーブの検出 (mode 未指定時は車と同じ基準 (道の基準値のみ) で検出する)
    // 交差点は絞り込む前のデータで判定する (モードで外れた道との交差点も区切るため)
    const sharpTurnMinRadius = profile ? profile.sharpTurnMinRadius : 0;
    const sharpTurns = sharpTurnMinRadius === undefined
        ? []
        : detectSharpTurnsOnPath(mapData, pathEdges, beginNodeId, {
            minRadius: sharpTurnMinRadius,
            junctions: collectRoadJunctions(rawOsmData),
            bounds: bbox,
        });

    // 幅員の網羅率は経路の区間について求める (タイルは経路の周りだけ取得するため、地図全体では意味のある値にならない)
    const pathSegments = pathEdges.flatMap((id) => {
        const edge = mapData.edges[id];
        return edge && "segments" in edge ? edge.segments : [];
    });

    return {
        found: true,
        coords: pathCoords,
        totalDistance: calcTotalDistance(pathCoords),
        totalIntersections: countPassedIntersections(mapData, pathNodes),
        sharpTurns,
        snapDistance,
        widthCoverage: measureSegmentsWidthCoverage(pathSegments),
        totalTime: profile
            ? travelTimeSeconds(profile.speed, pathSegments.map((s) => ({ ...s, distance: distanceOf(s.begin_coordinate, s.end_coordinate) })))
            : null,
        infoGraph,
    };
}