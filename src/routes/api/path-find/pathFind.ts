import { transientSplit } from '$lib/transient-split';
import { calculateEdgeCost, pathFind } from './path_finder';
import { largestComponentEdges } from '$lib/utils/graph';
import { MODE_PROFILES } from '$lib/mode_profiles';
import type { ModeId, ModeProfile } from '$lib/mode_rules';
import { collectRoadJunctions, detectSharpTurnsOnPath } from '$lib/sharp_turn';
import { CrossConvert } from '$lib/cross_transform';
import { transformOSMMapToOSMGraph } from '$lib/osm/graph';
import { fold2DegreeEdges } from '$lib/fold2degree';

import { requireOSMData } from '$lib/osm';
import { overpassFetcher } from '$lib/osm/osm-fetcher';
import { trimOSMDataByMode, trimOSMDataByWayHighway } from '$lib/osm/osm-data';
import { distanceOf } from '$lib/utils/haversine';
import { travelTimeSeconds } from './travel_speed';
import { applyGsiWidths, GsiRoadIndex, measureSegmentsWidthCoverage, removeNarrowEdges } from '$lib/road_width';
import { validateGsiRoadTile, type GsiRoadSegment } from '$lib/gsi/parse';
import { GSI_FETCH_BUDGET_MS, GSI_TILE_ZOOM, MAX_GSI_TILES, requireGsiRoadSegmentsForTiles, tileKey, tilesAlongPath, type GsiTile } from '$lib/gsi';
import { fetchGsiRoadTile } from '$lib/gsi/gsi-fetcher';
import { meshesAlongPath, MAX_PLATEAU_MESHES, PLATEAU_FETCH_BUDGET_MS, requirePlateauObstacles, VIEW_HEIGHT_M, type PlateauObstacleMap } from '$lib/plateau';
import { fetchPlateauMesh, isPlateauEnabled } from '$lib/plateau/plateau-fetcher';
import { applyIntersectionVisibility, computeIntersectionVisibility, ObstacleIndex } from '$lib/intersection_view';
import type { RequestContext } from '$lib/tracing/requestContext';
import { getBoundaryBox } from '$lib/osm/path-boundary';
import type { PathFindResult } from '$lib/api/path-find';
import { buildInformationGraph } from './infoGraph';
import { formatPathScores, summarizePathScores, type IntersectionViewParts, type PathScoreSummary } from '$lib/path_scores';
import { buildPathDetail, formatPathDetailLines, logPathDetail, type PathDetail } from '$lib/path_detail';
import type { OSMCacheManager } from '$lib/osm/types';
import { cachedFetcher, TableCache } from '$lib/utils/cache';
import { validatePlateauMesh, type PlateauMeshData } from '$lib/plateau/parse';
import { FSCacheManager } from '$lib/utils/cache/fsCacheManager';
import { env } from "$env/dynamic/private";
import { join } from 'path';

/**
 * 始点・終点を道に吸着したときに許すずれの上限 [m]
 * これより遠い道にしか吸着できない場合は、間違った場所への経路を黙って返さないように「到達できない」とする (仮の値)
 */
export const MAX_SNAP_DISTANCE_M = 200;

/**
 * 経路の辺・ノードごとの詳細を、コンソールにも表で出すか (環境変数 PATH_DETAIL_LOG=1 のとき)
 * Tracing が有効なら、この設定によらず Tracing には残す (/debug/trace であとから見られる)
 */
function isPathDetailLogEnabled(): boolean {
    return env.PATH_DETAIL_LOG === "1";
}

/** OSM のキャッシュと同じディレクトリの下の plateau/ に保存する */
function getPlateauCacheDir(): string {
    const cacheDir = env.OSM_CACHE_DIR;
    if (!cacheDir) {
        throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
    }
    return join(cacheDir, "plateau");
}

/** OSM のキャッシュと同じディレクトリの下の gsi/ に保存する */
function getGsiCacheDir(): string {
    const cacheDir = env.OSM_CACHE_DIR;
    if (!cacheDir) {
        throw new Error("OSM_CACHE_DIR 環境変数が設定されていません");
    }
    return join(cacheDir, "gsi");
}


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
 * @param wayHighway 通行できる highway 種別 (mode を指定した場合は使わない)
 * @param mode 移動モード。指定した場合、通行可否・一方通行の扱いは mode_rules.ts のルールで決まる
 */
export async function doPathFind(
    reqCtx: RequestContext,
    begin: App.Coordinate,
    end: App.Coordinate,
    parameters: App.SearchParameters,
    wayHighway: string[],
    cacheManager: OSMCacheManager,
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
    let baseViewScores: Map<App.EdgeId, number> | undefined;
    if (profile?.minRoadWidth === undefined) {
        const graph = reqCtx.measure("transform", () => transformOSMMapToOSMGraph(osmData));
        const converted = reqCtx.measure("crossConvert", () => CrossConvert(graph));
        if (converted instanceof Error) {
            throw converted;
        }
        osmGraph = graph;
        crossGraph = converted;
        // 見通しを掛ける前の視界スコア (曲がる角度だけで決まる値)。パスごとにここへ戻してから掛け直す
        baseViewScores = new Map();
        for (const edge of Object.values(converted.edges)) {
            if (edge.type === "MapVCrossEdge") baseViewScores.set(edge.id, edge.view_score);
        }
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
    const plateauFetcher = cachedFetcher([
        /**
        * メモリに持つメッシュ数の上限 (仮の値)。
        * 探索 1 回の最大メッシュ数 (MAX_PLATEAU_MESHES) の 2 倍とした
        */
        new TableCache<string, PlateauMeshData>(256),

        new FSCacheManager(
            getPlateauCacheDir,
            (mesh: string) => `${mesh}.json`,
            fname => fname.endsWith(".json") ? fname.slice(0, -5) : null,
            validatePlateauMesh
        )
    ], fetchPlateauMesh);

    const gsiFetcher = cachedFetcher([
        /**
        * メモリに持つタイル数の上限 (仮の値)。超えたら最も長く使われていないタイルから捨てる (ファイルのキャッシュは残る)
        * 探索 1 回の最大タイル数 (MAX_GSI_TILES) の 2 倍とした
        */
        new TableCache<GsiTile, GsiRoadSegment[]>(2048),

        new FSCacheManager<GsiTile, GsiRoadSegment[]>(
            getGsiCacheDir,
            (tile) => `${GSI_TILE_ZOOM}-${tile.x}-${tile.y}.json`,
            fname => fname.endsWith(".json") ? (() => {
                const parts = fname.slice(0, -5).split("-");
                if (parts.length !== 3) return null;
                const [zoomStr, xStr, yStr] = parts;
                const zoom = parseInt(zoomStr);
                const x = parseInt(xStr);
                const y = parseInt(yStr);
                if (isNaN(zoom) || isNaN(x) || isNaN(y)) return null;
                return { zoom, x, y };
            })() : null,
            validateGsiRoadTile
        )
    ], fetchGsiRoadTile);

    let result: PathFindResult;
    let scores: PathScoreSummary | undefined;
    let detail: PathDetail | undefined;
    let pass = 1;
    for (; ; pass++) {
        const [gsiSegments, obstacles] = await Promise.all([
            reqCtx.measureAsync("gsiFetch", () =>
                requireGsiRoadSegmentsForTiles([...tiles.values()], gsiFetcher, {
                    budgetMs: Math.max(0, deadline - Date.now()),
                }),
            ),
            plateauEnabled
                ? reqCtx.measureAsync("plateauFetch", () =>
                    requirePlateauObstacles([...meshes], plateauFetcher, {
                        heightM: VIEW_HEIGHT_M,
                        budgetMs: Math.max(0, plateauDeadline - Date.now()),
                    }),
                )
                : Promise.resolve(null),
        ]);
        ({ result, scores, detail } = searchWithWidths(reqCtx, { begin, end, parameters, profile, osmGraph, crossGraph, baseViewScores, osmData, rawOsmData, bbox }, gsiSegments, obstacles));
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
        // 最後の探索 (応答に使った経路) のスコアだけを出す。Tracing にも残して、あとから見返せるようにする
        if (scores) {
            const text = formatPathScores(scores);
            console.info(text);
            for (const line of text.split("\n")) reqCtx.log(line);
        }
        if (detail) {
            if (isPathDetailLogEnabled()) logPathDetail(detail);
            for (const line of formatPathDetailLines(detail)) reqCtx.log(line);
        }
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
    /** crossGraph の交差点の中の辺の、見通しを掛ける前の視界スコア (crossGraph を共有するときだけ) */
    baseViewScores: Map<App.EdgeId, number> | undefined;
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
    { begin, end, parameters, profile, crossGraph: sharedCrossGraph, baseViewScores, osmGraph, osmData, rawOsmData, bbox }: SearchContext,
    gsiSegments: GsiRoadSegment[],
    obstacles: PlateauObstacleMap | null = null,
): { result: PathFindResult; scores?: PathScoreSummary; detail?: PathDetail } {
    let crossGraph: App.CrossConvertedGraph;
    let viewOsmGraph: App.OSMGraph;
    if (sharedCrossGraph && osmGraph) {
        // 前のパスで補完した幅員を OSM の値に戻す (幅員で道は除去しないので、トポロジは変わらない)
        for (const edge of Object.values(sharedCrossGraph.edges)) {
            if (edge.type === "MapVCrossEdge") {
                // 前のパスで掛けた見通しを外す (掛け直すのは下の applyIntersectionVisibility)
                edge.view_score = baseViewScores?.get(edge.id) ?? edge.view_score;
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

    // 交差点の中の辺の視界スコアを、角度と PLATEAU の見通し度に分けて控えておく (経路のスコアの集計用)
    // 見通しを掛ける前の view_score が角度から求めた値になる
    const intersectionParts = new Map<App.EdgeId, IntersectionViewParts>();
    for (const edge of Object.values(crossGraph.edges)) {
        if (edge.type === "MapVCrossEdge") intersectionParts.set(edge.id, { angle: edge.view_score, plateau: null });
    }

    // 交差点の見通しを視界スコアに掛ける (建物の有無が分からない交差点はそのまま)
    if (obstacles && obstacles.coveredMeshes.size > 0) {
        const visibility = reqCtx.measure("intersectionView", () => computeIntersectionVisibility(viewOsmGraph, new ObstacleIndex(obstacles)));
        // applyIntersectionVisibility と同じく、両端の見通し度のうち悪い方
        for (const [id, parts] of intersectionParts) {
            const edge = crossGraph.edges[id];
            const known = [visibility.get(edge.begin), visibility.get(edge.end)].filter((v): v is number => v !== undefined);
            if (known.length > 0) parts.plateau = Math.min(...known);
        }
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
            result: {
                found: false,
                reason: "BEGIN_UNREACHABLE",
                message: `出発地の近く (${MAX_SNAP_DISTANCE_M}m 以内) に、このモードで通れる道が見つかりません`,
            },
        };
    }
    if (snapDistance.end > MAX_SNAP_DISTANCE_M) {
        return {
            result: {
                found: false,
                reason: "END_UNREACHABLE",
                message: `目的地の近く (${MAX_SNAP_DISTANCE_M}m 以内) に、このモードで通れる道が見つかりません`,
            },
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
            result: {
                found: false,
                reason: "NO_ROUTE",
                message: "経路が見つかりませんでした。",
            },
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

    const result: PathFindResult = {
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
    // 辺・ノードごとの詳細は行数が多いので、Tracing が有効なとき (requestId がある) か PATH_DETAIL_LOG=1 のときだけ作る
    const detail = reqCtx.requestId !== undefined || isPathDetailLogEnabled()
        ? buildPathDetail(mapData, pathEdges, pathNodes, intersectionParts, (edge) => calculateEdgeCost(edge, parameters, searchOptions))
        : undefined;
    return { result, scores: summarizePathScores(mapData, pathEdges, intersectionParts), detail };
}