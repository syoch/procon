import { CrossConvert } from "../../src/lib/cross_transform";
import { fold2DegreeEdges } from "../../src/lib/fold2degree";
import { largestComponentEdges } from "../../src/lib/utils/graph";
import { transformOSMMapToOSMGraph } from "../../src/lib/osm/graph";
import { transientSplit } from "../../src/lib/transient-split";
import { pathFind } from "../../src/routes/api/path-find/path_finder";
import { collectRoadJunctions, detectSharpTurnsOnPath } from "../../src/lib/sharp_turn";
import { measureSegmentsWidthCoverage } from "../../src/lib/road_width";
import { MODE_PROFILES } from "../../src/lib/mode_profiles";
import type { ModeId } from "../../src/lib/mode_rules";
import { trimOSMDataByMode } from "../../src/lib/mode_rules";
import { splitOSMData, mergeOSMData, trimOSMData } from "../../src/lib/osm/osm-data";
import { parsedProfile } from "../lib/profile";
import { divideBoundary, simplifyBoundaries } from "../../src/lib/osm/boundary";
import { clone, fixtureBoundary, loadFixture, pickEndpointsOnMainComponent } from "../lib/data";
import { runContextIterations, summarizeContexts } from "../lib/harness";
import type { Scenario } from "./types";

/**
 * 1 回の経路探索にかかる CPU を段ごとに測る。
 *
 * 本番の `RequestContext` は `getOsmDataFetcher` の取得しか計測していない。
 * グラフ構築・経路探索・急カーブ判定は現状どのログにも現れない。
 * このシナリオはその穴を埋める。
 *
 * GSI の幅員データ（`requireGsiRoadSegmentsForTiles`）はネットワーク依存なので含めない。
 * 本番では `MAX_GSI_PASSES` 回グラフを作り直すので、グラフ構築と探索の段は
 * 1 パスあたりの値であり、実際には最大その回数倍になる。
 */
const MODE: ModeId = "car";

export const pipelineScenario: Scenario = {
  name: "pipeline",
  description: "1 回の経路探索（キャッシュ済み）にかかる CPU を段ごとに測る",
  async run({ iterations, warmup }) {
    const profile = parsedProfile(MODE);
    const parameters = MODE_PROFILES[MODE].defaultParameters;
    const fixture = loadFixture();
    const boundary = fixtureBoundary();
    const cellCount = divideBoundary(boundary).length;

    // 始点・終点は最大連結成分上の実ノードから選ぶ。
    // bbox の補間点だと道から離れ、transientSplit が「エッジの長さがゼロです」で
    // 警告を出し、pathFind が空振りして時間を計測できなくなる。
    const probe = buildSearchGraph(trimOSMDataByMode(clone(fixture), profile));
    const { begin, end } = pickEndpointsOnMainComponent(mainComponentCoordinates(probe));

    let info: Record<string, string | number | boolean> = {};
    const contexts = await runContextIterations({ warmup, iterations }, (ctx, i) => {
      // clone は測定対象ではないので measure の外で行う
      const data = clone(fixture);

      const divided = ctx.measure("divideBoundary", () => divideBoundary(boundary));
      const simplified = ctx.measure("simplifyBoundaries", () => simplifyBoundaries(divided));
      const split = ctx.measure("splitOSMData", () => splitOSMData(divided, [data]));

      // getOsmDataFetcher の read 側と同じ構造: セルごとのデータを結合してから境界で trim する
      const merged: App.OSMData = { elements: [] };
      ctx.measure("mergeOSMData", () => mergeOSMData(merged, split.map(([, chunk]) => chunk)));
      ctx.measure("trimOSMData", () => trimOSMData(merged, boundary));

      const osmData = ctx.measure("trimOSMDataByMode", () => trimOSMDataByMode(data, profile));
      const osmGraph = ctx.measure("transformOSMMapToOSMGraph", () => transformOSMMapToOSMGraph(osmData));
      const crossGraph = ctx.measure("CrossConvert", () => CrossConvert(osmGraph));
      if (crossGraph instanceof Error) throw crossGraph;
      const searchGraph = ctx.measure("fold2DegreeEdges", () => fold2DegreeEdges(crossGraph));
      if (searchGraph instanceof Error) throw searchGraph;
      const mainEdges = ctx.measure("largestComponentEdges", () => largestComponentEdges(searchGraph));

      const [beginNode, endNode] = ctx.measure("transientSplit", () => [
        transientSplit(searchGraph, begin, mainEdges),
        transientSplit(searchGraph, end, mainEdges),
      ] as const);

      const path = ctx.measure("pathFind", () => pathFind(searchGraph, [beginNode], [endNode], parameters, profile));

      // 急カーブを検出しなくても段の測定値は意味を持つ
      const junctions = ctx.measure("collectRoadJunctions", () => collectRoadJunctions(osmData));
      const sharpTurnCount = ctx.measure("detectSharpTurnsOnPath", () =>
        profile.sharpTurnMinRadius === undefined || path.length === 0
          ? 0
          : detectSharpTurnsOnPath(searchGraph, path, beginNode, {
            minRadius: profile.sharpTurnMinRadius,
            junctions,
            bounds: boundary,
          }).length,
      );

      const segments = path.flatMap((edgeId) =>
        "segments" in searchGraph.edges[edgeId] ? searchGraph.edges[edgeId].segments : [],
      );
      ctx.measure("measureSegmentsWidthCoverage", () => measureSegmentsWidthCoverage(segments));

      if (i === warmup) {
        info = {
          mode: MODE,
          cellCount,
          simplifiedRegionCount: simplified.length,
          splitChunkCount: split.length,
          fixtureNodes: fixture.elements.filter((e) => e.type === "node").length,
          fixtureWays: fixture.elements.filter((e) => e.type === "way").length,
          searchGraphNodes: Object.keys(searchGraph.nodes).length,
          searchGraphEdges: Object.keys(searchGraph.edges).length,
          componentEdges: mainEdges.size,
          pathLength: path.length,
          sharpTurnCount,
        };
      }
    });

    const stages = summarizeContexts(contexts);
    return {
      scenario: "pipeline",
      stages,
      total: Object.values(stages).reduce((sum, s) => sum + s.median, 0),
      info,
    };
  },
};

function buildSearchGraph(osmData: App.OSMData): App.SearchGraph {
  const crossGraph = CrossConvert(transformOSMMapToOSMGraph(osmData));
  if (crossGraph instanceof Error) throw crossGraph;
  const searchGraph = fold2DegreeEdges(crossGraph);
  if (searchGraph instanceof Error) throw searchGraph;
  return searchGraph;
}

function mainComponentCoordinates(graph: App.SearchGraph): { coordinate: App.Coordinate }[] {
  const mainEdges = largestComponentEdges(graph);
  const seen = new Set<App.NodeId>();
  const coordinates: { coordinate: App.Coordinate }[] = [];
  for (const edgeId of mainEdges) {
    const edge = graph.edges[edgeId];
    for (const nodeId of [edge.begin, edge.end]) {
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      const node = graph.nodes[nodeId];
      if (node?.coordinate) coordinates.push({ coordinate: node.coordinate });
    }
  }
  return coordinates;
}
