import { CrossConvert } from "./cross_transform";
import { fold2DegreeEdges } from "./fold2degree";
import { transformOSMMapToOSMGraph } from "./osm/graph";

/**
 * OSM データから探索用グラフを 1 回で作る。
 *
 * 本番の doPathFind は各段を個別に計測するためこのヘルパーを使わない。
 * ベンチやテストのように「出来上がった SearchGraph だけが要る」呼び出しで使う。
 */
export function buildSearchGraph(osmData: App.OSMData): App.SearchGraph {
  const crossGraph = CrossConvert(transformOSMMapToOSMGraph(osmData));
  if (crossGraph instanceof Error) throw crossGraph;
  const searchGraph = fold2DegreeEdges(crossGraph);
  if (searchGraph instanceof Error) throw searchGraph;
  return searchGraph;
}
