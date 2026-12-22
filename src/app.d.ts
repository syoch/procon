// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// Reference Primitives
		type NodeId = string;
		type EdgeId = string;

		// Representation Primitives
		type Coordinate = {
			lng: number,
			lat: number
		};

		/**
		 * エッジの通行可能な向き。
		 *
		 * forward = begin → end のみ通行可、backward = end → begin のみ通行可、
		 * both = 両方向通行可、none = どちら向きも通行不可。
		 */
		type TravelDirection = "both" | "forward" | "backward" | "none";

		// Graph Primitives

		/**
		 *  OSM 地図上のノードを表す。
		 *
		 *  OSM からのデータ取得時は交差点を含め MapNode として取得するが、
		 * 交差点変換後は MapVCrossNode に変換される。
		 */
		type MapNode = {
			/** 型を識別するための固定値 */
			type: "MapNode",
			/** ノード識別子 */
			id: NodeId,
			/** 座標 */
			coordinate: Coordinate,
			/** 隣接するエッジの参照リスト */
			edges: EdgeId[];
			/** 交通の制御 (信号・一時停止)。OSM のノードのタグから求める (traffic_control.ts) */
			control?: NodeControl;
		};

		/**
		 * ノードにある交通の制御
		 * signals: 信号 / stop: 一時停止 (direction はその一時停止が向く way の向き。無ければ向きの指定なし)
		 */
		type NodeControl =
			| { kind: "signals" }
			| { kind: "stop"; direction?: "forward" | "backward"; all?: boolean };

		/**
		 *  OSM 地図上のエッジを表す。
		 *
		 *  OSM からのデータ取得時は直線上の連続するエッジを統合せずに OSMEdge として取得する。
		 * 交差点において、交差点変換後は MapVCrossEdge に変換される。
		 * その他のエッジ (次数が 2 となる一本道を連結するエッジ) は foldDegree2Edges により FoldedEdge に変換される
		 */
		type OSMEdge = {
			/** 型を識別するための固定値 */
			type: "OSMEdge",
			/** エッジ識別子 */
			id: EdgeId;

			/** 始点ノード識別子 */
			begin: NodeId;
			/** 終点ノード識別子 */
			end: NodeId;

			/** OSM 上の道路の種類 */
			highway: string;
			/** OSM 上の幅員情報 */
			width: number | null;
			/** OSM 上の歩道情報 */
			sidewalk: string | null;
			/** OSM の maxspeed タグ (道路標識による最高速度) [km/h]。無ければ null */
			maxspeed: number | null;
			/** OSM の lanes タグ (車線数)。無ければ null */
			lanes: number | null;
			/** OSM 上の tags */
			tags: Record<string, string>;
			/** 通行可能な向き */
			direction: TravelDirection;
		};

		/** 交差点変換後の交差点を表すノード */
		type MapVCrossNode = {
			/** 型を識別するための固定値 */
			type: "MapVCrossNode",
			/** ノード識別子 */
			id: NodeId,

			/** 座標 */
			coordinate: Coordinate,
			/** 隣接するエッジの参照リスト */
			edges: EdgeId[],

			/** 交差点変換後のグループ化されたノードの参照リスト */
			group_nodes: NodeId[]
		};

		/**
		 * 交差点での曲がり方 (turn.ts)
		 * straight: 直進 / follow: 道なり (同じ道のまま向きが変わる) / left: 左折 / right: 右折 / uturn: U ターン
		 */
		type TurnKind = "straight" | "follow" | "left" | "right" | "uturn";

		/**
		 * 交差点変換後の交差点において作成される仮想的なエッジ。
		 * 「begin の進入方向から入り、end の方向へ出る」向き付きの辺 (逆向きは別の辺)
		 */
		type MapVCrossEdge = {
			/** 型を識別するための固定値 */
			type: "MapVCrossEdge",
			/** エッジ識別子 */
			id: EdgeId;

			/** 始点ノード識別子 */
			begin: NodeId;
			/** 終点ノード識別子 */
			end: NodeId;

			/** 視界スコア (PLATEAU の建物から求めた、進入方向からの見通し。データが無ければ 1) */
			view_score: number;
			/** 通行可能な向き (交差点の中の辺は begin → end の "forward") */
			direction: TravelDirection;
			/** 曲がり方 (無ければ直進とみなす) */
			turn?: TurnKind;
			/** 曲がる角度 [度]。左が正、右が負 */
			turn_angle?: number;
			/** この交差点に信号がある (同じ交差点の続きとみなす場合は false。traffic_control.ts) */
			signal?: boolean;
			/** 入る道 (begin の方向) に一時停止がある */
			stop?: boolean;
		};


		/**
		 * 次数畳み込みによって生成された部分的なエッジの情報 (セグメント)
		 */
		type Segment = {
			/** 始点の座標 */
			begin_coordinate: Coordinate,
			/** 終点の座標 */
			end_coordinate: Coordinate,
			/** OSM 上の道路の種類 */
			highway: string,
			/** OSM 上の幅員情報 */
			width: number | null,
			/** OSM 上の歩道情報 */
			sidewalk: string | null,
			/** OSM の maxspeed タグ (道路標識による最高速度) [km/h]。無ければ null */
			maxspeed?: number | null,
			/** OSM の lanes タグ (車線数)。無ければ null */
			lanes?: number | null,
			/** OSM 上の tags */
			tags: Record<string, string>
		}

		/**
		 * 次数が 2 のノードを畳み込んだエッジ
		 */
		type FoldedEdge = {
			/** 型を識別するための固定値 */
			type: "FoldedEdge",
			/** エッジ識別子 */
			id: EdgeId;

			/** 始点ノード識別子 */
			begin: NodeId;
			/** 終点ノード識別子 */
			end: NodeId;

			/** 経由するセグメントのリスト */
			segments: Segment[];
			/** 通行可能な向き */
			direction: TravelDirection;
		};

		/** スコアが計算されたエッジ */
		type ComputedEdge = {
			/** 型を識別するための固定値 */
			type: "ComputedEdge",
			/** エッジ識別子 */
			id: EdgeId;

			/** 始点ノード識別子 */
			begin: NodeId;
			/** 終点ノード識別子 */
			end: NodeId;

			/** セグメント */
			segments: Segment[];

			/** スコア */
			width_score: number;
			/** スコア */
			view_score: number;
			/** スコア */
			mix_score: number;
			/** 幅が既知の segment の幅員の最小値 [m]。既知の segment が無ければ null */
			min_known_width: number | null;
			/** 通行可能な向き */
			direction: TravelDirection;
		};

		type SplittedNode = {
			/** 型を識別するための固定値 */
			type: "SplittedNode",
			/** ノード識別子 */
			id: NodeId,
			/** 座標 */
			coordinate: Coordinate,
			/** 隣接するエッジの参照リスト */
			edges: EdgeId[],
		};

		// Graph Types
		/** OSM から取得したグラフ */
		type OSMGraph = {
			nodes: { [key: NodeId]: MapNode };
			edges: { [key: EdgeId]: OSMEdge };
		};

		/**
		 * 交差点変換後のグラフ
		 *
		 * crossConvert: OSMGraph -> CrossConvertedGraph
		 */
		type CrossConvertedGraph = {
			nodes: { [key: NodeId]: MapNode | MapVCrossNode };
			edges: { [key: EdgeId]: OSMEdge | MapVCrossEdge };
		};

		/**
		 * 次数 2 を畳み込んだ、探索用のグラフ
		 *
		 * deg(V) >= 3 となるノードは交差点変換されるので、MapVCrossNode となる。
		 * deg(V) = 2 となるノードは畳み込まれるので nodes の直和型には含まれない。
		 *
		 * fold2DegreeEdges: CrossConvertedGraph -> SearchGraph
		 */
		type SearchGraph = {
			nodes: { [key: NodeId]: MapVCrossNode | SplittedNode };
			edges: { [key: EdgeId]: MapVCrossEdge | FoldedEdge | ComputedEdge };
		};

		/**
		 * (デバッグ用途) 任意のノードとエッジを持つグラフ
		 *
		 * 主に DebugMapData/DebugGraphData で使用する。
		 */
		type GenericMap = {
			nodes: { [key: App.NodeId]: App.MapVCrossNode | App.MapNode | App.SplittedNode };
			edges: {
				[key: App.EdgeId]:
				| App.OSMEdge
				| App.MapVCrossEdge
				| App.FoldedEdge
				| App.ComputedEdge;
			};
		};

		/**
		 * 経路探索パラメーター
		 */
		type SearchParameters = {
			mix_score_weight: number;
			view_score_weight: number;
			width_score_weight: number;
			lambda: number;
			/** 避けたいもの (曲がる・信号・一時停止)。true の項目を避ける。省略時はどれも避けない (avoid.ts) */
			avoid?: AvoidSettings;
		};

		/** 避けたいものの設定 (avoid.ts)。true なら考慮して避ける */
		type AvoidSettings = {
			/** 交差点で曲がる (右折・左折・U ターン) */
			turn: boolean;
			/** 信号のある交差点 */
			signal: boolean;
			/** 一時停止 */
			stop: boolean;
		};

		type OSMRawWay = {
			type: "way";
			id: number;
			nodes: number[];
			tags: Record<string, string>;
		}

		type OSMRawNode = {
			type: "node";
			id: number;
			lat: number;
			lon: number;
			/** ノードのタグ (信号・一時停止などを読む)。タグの無いノードと、タグを取る前に作ったキャッシュには無い */
			tags?: Record<string, string>;
		};

		type OSMData = {
			elements: (OSMRawWay | OSMRawNode)[]
		};
		type InformationGraph = {
			type: ("start" | "finish" | "straight" | "left" | "right" | "uturn" | "segments")[];
			distance: number[]; // 曲がるまでの累積距離
			tags: (Record<string, string> | null)[];
			crossingRoadNames: (string | null)[];
		};
	}
}

export { };
