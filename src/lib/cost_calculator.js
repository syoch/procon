import { scoreMix, scoreWidth } from "./mode_scoring";

/**
 * @brief コスト計算を行う
 * @param {App.FoldedEdge} folded_edge
 * @param {import("zod").infer<typeof import("../routes/api/path-find/query").profileSchema>} [scoring] 移動モードごとのスコアの定義 (省略時は全モード共通の計算)
 * @returns {App.ComputedEdge | Error} //コスト計算後のエッジ
 */
export function CalculateCost(folded_edge, scoring) {
  let widthScore = 0; // 幅員スコア
  let mixScore = 0; // 混在スコア(歩行者と自転車の混在度)
  let viewScore = 0; // 視界スコア

  if (folded_edge.type === "FoldedEdge") {
    /** @type {App.Segment[]} */
    const segments = folded_edge.segments || [];

    // --- 1. 各属性の統計（代表値・平均値）を計算 ---
    const primaryHighway = getMostFrequentAttribute(segments, "highway");
    const primarySidewalk = getMostFrequentAttribute(segments, "sidewalk");
    const averageWidth = calculateAverageWidth(segments);
    const minKnownWidth = calculateMinWidth(segments);
    const minKnownLanes = calculateMinLanes(segments);

    /* 集計結果の表示 */
    /*
    console.log({
      "FoldedEdge.": true,
      id: folded_edge.id,
      segmentCount: segments.length,
      highway: primaryHighway,   // 最も多く登場した highway
      width: averageWidth,       // width の平均値 (数値または undefined)
      sidewalk: primarySidewalk, // 最も多く登場した sidewalk
    });
    */

    // --- 2. 代表値・平均値を使った各種スコアの計算 ---
    /* 振幅スコアの計算 */
    // 「対向車とすれ違えるか」で決める (mode_scoring.ts)。2 車線以上の道は満点、一方通行の道は 1 台通れる幅で決める。
    // 決められない (幅も車線数も分からない) 場合は highway 種別から推定する
    widthScore =
      scoreWidth(scoring, averageWidth, {
        lanes: minKnownLanes ?? undefined,
        oneWay: folded_edge.direction !== "both",
      }) ?? calculateWidthScore(averageWidth, primaryHighway);

    /* 混在スコアの計算 */
    // モードごとの定義があり、幅が分かるか歩道タグが無い場合はそちらを使う (mode_scoring.ts)
    mixScore = (scoring ? scoreMix(scoring, primarySidewalk, primaryHighway, averageWidth) : null)
      ?? calculateMixScore(primarySidewalk, primaryHighway);

    /* 視界スコアの計算 */
    viewScore = calculateViewScore(folded_edge,primaryHighway);

    /* 計算結果を表示 */
    /* console.log("scores",{
      id: folded_edge.id,
      widthScore: widthScore,
      mixScore: mixScore,
      viewScore: viewScore,
    }); */
    /*folded_edgeの表示*/
    /* console.log("FoldedEdge", {
      id: folded_edge.id, 
      begin: folded_edge.begin,
      end: folded_edge.end,
      first_segments_begin: folded_edge.segments[0].begin_coordinate,
      first_segments_end: folded_edge.segments[0].end_coordinate,
      last_segments_begin: folded_edge.segments[folded_edge.segments.length - 1].begin_coordinate,
      last_segments_end: folded_edge.segments[folded_edge.segments.length - 1].end_coordinate,
    }); */


    // --- 3. computedEdge の生成 ---
    /** @type {App.ComputedEdge} */
    const computedEdge = {
      type: "ComputedEdge",
      id: folded_edge.id,
			begin: folded_edge.begin,
			end: folded_edge.end,
      width_score: widthScore,
      view_score: viewScore,
      mix_score: mixScore,
      min_known_width: minKnownWidth,
      // path_finder は segments から距離を計算し、direction で通行可否を判定する
      segments: folded_edge.segments,
      direction: folded_edge.direction,
    };

    /* ComputedEdgeを表示 */
    /*
    console.log("ComputedEdge", {
    type: computedEdge.type,
          id: computedEdge.id,
			begin: computedEdge.begin,
			end: computedEdge.end,
    width_score: computedEdge.width_score,
    mix_score: computedEdge.mix_score,
    view_score: computedEdge.view_score,
    });
    */

    return computedEdge;
  }

  return new Error("Invalid edge type. Expected FoldedEdge.");
}

// -------------------------------------------------------------
// 【集計用ヘルパー関数】
// -------------------------------------------------------------

/**
 * segments 配列の中から指定キーの「最も出現頻度が高い値（最頻値）」を取得する
 * @param {App.Segment[]} segments
 * @param {keyof App.Segment} key
 * @returns {string | undefined}
 */
function getMostFrequentAttribute(segments, key) {
  /** @type {Record<string, number>} */
  const counts = {};

  for (const seg of segments) {
    const val = seg[key];
    if (typeof val === "string") {
      counts[val] = (counts[val] || 0) + 1;
    }
  }

  let mostFrequent = undefined;
  let maxCount = 0;

  for (const [val, count] of Object.entries(counts)) {
    if (count > maxCount) {
      maxCount = count;
      mostFrequent = val;
    }
  }

  return mostFrequent;
}

/**
 * segments 配列の中から数値形式の width の平均値を計算する
 * @param {App.Segment[]} segments
 * @returns {number | undefined}
 */
function calculateAverageWidth(segments) {
  let sum = 0;
  let count = 0;

  for (const seg of segments) {
    if (typeof seg.width === "number" && !isNaN(seg.width) && seg.width > 0) {
      sum += seg.width;
      count++;
    }
  }

  return count > 0 ? sum / count : undefined;
}

/**
 * segments 配列の中から幅が既知の区間の最小値を計算する (平均幅と同じ既知判定を使う)
 * 幅が既知の区間が無ければ null を返す
 * @param {App.Segment[]} segments
 * @returns {number | null}
 */
function calculateMinWidth(segments) {
  let min = null;

  for (const seg of segments) {
    if (typeof seg.width === "number" && !isNaN(seg.width) && seg.width > 0) {
      min = min === null ? seg.width : Math.min(min, seg.width);
    }
  }

  return min;
}

/**
 * 区間の中で分かっている車線数 (lanes タグ) のうち、最も少ない値 (すれ違えるかは一番狭い所で決まるため)
 * @param {App.Segment[]} segments
 * @returns {number | null} 分かる区間が無ければ null
 */
function calculateMinLanes(segments) {
  let min = null;
  for (const seg of segments) {
    if (typeof seg.lanes === "number" && Number.isFinite(seg.lanes) && seg.lanes > 0) {
      min = min === null ? seg.lanes : Math.min(min, seg.lanes);
    }
  }
  return min;
}

/**
 * 幅員スコアの計算
 * @param {number | undefined} width
 * @param {string | undefined} highway
 * @returns {number}
 */
function calculateWidthScore(width, highway) {
  if (!width) {
    // widthが未定義の場合はhighway属性から推定
    switch (highway) {
      case "motorway":
        return 1.0; // 高速道路
      case "trunk":
        return 0.9; // 幹線道路
      case "primary":
        return 0.8; // 主要国道
      case "secondary":
        return 0.6; // 国道・主要地方道
      case "tertiary":
        return 0.4; // 一般主要道
      case "unclassified":
        return 0.3; // 一般道
      case "residential":
        return 0.1; // 住宅街の道路
      default:
        return 0.3; // 不明な場合(遊歩道も考慮したほうがいいかも)
    }
  }
  if (width >= 6.0) {
    return 1.0; // 6m以上：非常に安全
  } else if (width >= 3.0) {
    return 0.7; // 3m以上：普通
  } else {
    return 0.1; // 狭い
  }
}

/**
 * 混在スコアの計算
 * @param {string | undefined} sidewalk
 * @param {string | undefined} highway
 * @returns {number}
 */
function calculateMixScore(sidewalk, highway) {
  if (!sidewalk) {
    // sidewalkが未定義の場合はhighway属性から推定
    switch (highway) {
      case "motorway":
        return 1.0; // 高速道路(歩行者・自転車禁止)
      case "trunk":
      case "primary":
      case "secondary":
      case "tertiary":
        return 0.8; // 一般主要道(歩道あり・自転車通行可)
      case "unclassified":
      case "residential":
        return 0.3; // 一般道・住宅街の道路(路側帯があることが多い道路)
      default:
        return 0.1; // 不明な場合
    }
  }
  switch (sidewalk) {
    case "both":
      return 0.8; // 両側に歩道あり
    case "left":
    case "right":
    case "separate":
      return 0.6; // 片側または独立歩道
    case "none":
      return 0.3; // 歩道なし
    default:
      return 0.5;
  }
}

/**
 * 継ぎ目の前後で向きを比べる範囲 [m]。継ぎ目から道に沿ってこの距離だけ手前の点と先の点を取る。
 * 数 m おきの頂点のわずかな折れ曲がり (OSM の描き方のぶれ) は、前後 30m の範囲で見ると打ち消し合う。
 * residential の最小曲線半径 30m のカーブ (90° で約 47m) は、この範囲で十分とらえられる
 */
const VIEW_HALF_WINDOW_M = 15;

const EARTH_RADIUS_M = 6371008.8;

/**
 * セグメント列を、進行方向に並んだ折れ線 (平面座標 [m]) に直す。
 * セグメントの向きがそろっていなくても、共有する端点をたどってつなぐ。
 * points[i] と points[i + 1] が segments[i] の両端、cum[i] が始点から points[i] までの道のり。
 *
 * @param {App.Segment[]} segments
 * @returns {{ points: { x: number, y: number }[], cum: number[] } | null} つながっていない所があれば null
 */
function toPolyline(segments) {
  const origin = segments[0].begin_coordinate;
  const cosLat0 = Math.cos((origin.lat * Math.PI) / 180);
  /** @param {App.Coordinate} c */
  const toXY = (c) => ({
    x: (((c.lng - origin.lng) * Math.PI) / 180) * cosLat0 * EARTH_RADIUS_M,
    y: (((c.lat - origin.lat) * Math.PI) / 180) * EARTH_RADIUS_M,
  });
  /** @param {App.Coordinate} a @param {App.Coordinate} b */
  const same = (a, b) => a.lat === b.lat && a.lng === b.lng;

  // 最初のセグメントは、次のセグメントとつながる側を終点にする
  let [first, last] = [segments[0].begin_coordinate, segments[0].end_coordinate];
  const second = segments[1];
  if (second && (same(first, second.begin_coordinate) || same(first, second.end_coordinate))) {
    [first, last] = [last, first];
  }
  const coords = [first, last];
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    if (same(seg.begin_coordinate, last)) last = seg.end_coordinate;
    else if (same(seg.end_coordinate, last)) last = seg.begin_coordinate;
    else return null;
    coords.push(last);
  }

  const points = coords.map(toXY);
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  return { points, cum };
}

/**
 * 折れ線の上の、始点から道のり s [m] の点 (折れ線からはみ出す場合は端の点)
 * @param {{ points: { x: number, y: number }[], cum: number[] }} polyline
 * @param {number} s
 */
function pointAlong({ points, cum }, s) {
  if (s <= 0) return points[0];
  if (s >= cum[cum.length - 1]) return points[points.length - 1];
  let i = 0;
  while (cum[i + 1] < s) i++;
  const len = cum[i + 1] - cum[i];
  const t = len > 0 ? (s - cum[i]) / len : 0;
  return {
    x: points[i].x + (points[i + 1].x - points[i].x) * t,
    y: points[i].y + (points[i + 1].y - points[i].y) * t,
  };
}

/**
 * 視界スコア・道の曲率計算
 * @param {App.FoldedEdge} folded_edge
 * @param {string | undefined} primary_highway
 * @returns {number}
 */
function calculateViewScore(folded_edge,primary_highway) {
  if(folded_edge.segments.length < 2){
    /* console.log("folded_edgeのセグメントが1つしかないため、視界スコアを最大値に設定します。"); */
    return 1.0; // 直線道路の場合は視界スコアを最大値に設定
  }
  // セグメントを進行方向に並んだ折れ線 (平面座標 [m]) に直す
  const polyline = toPolyline(folded_edge.segments);
  if (polyline === null) {
    console.warn("folded_edgeのセグメントが連結されていません。");
    return 0; //セグメントが連結されていない場合は視界スコアを0に設定
  }

  const scores = [];
  for(let i=0;i<folded_edge.segments.length-1;i++){
    let vec1x,vec1y,vec2x,vec2y;

    const firstSeg = folded_edge.segments[i];

    // 継ぎ目 (firstSeg と次のセグメントの共有点) から、道に沿って VIEW_HALF_WINDOW_M だけ手前の点・先の点へのベクトルを作る
    // (隣のセグメントだけを見ると、細かい頂点のわずかな折れ曲がりで曲率が大きくなりすぎるため)
    const joint = polyline.points[i + 1];
    const jointDistance = polyline.cum[i + 1];
    const backPoint = pointAlong(polyline, jointDistance - VIEW_HALF_WINDOW_M);
    const aheadPoint = pointAlong(polyline, jointDistance + VIEW_HALF_WINDOW_M);
    vec1x = backPoint.x - joint.x;
    vec1y = backPoint.y - joint.y;
    vec2x = aheadPoint.x - joint.x;
    vec2y = aheadPoint.y - joint.y;
 // --- 2. 高速内積計算（関数呼び出しオーバーヘッドの削減） ---
    const dot = vec1x * vec2x + vec1y * vec2y;
    const mag1 = Math.sqrt(vec1x * vec1x + vec1y * vec1y);
    const mag2 = Math.sqrt(vec2x * vec2x + vec2y * vec2y);

    if (mag1 === 0 || mag2 === 0) {
      scores.push(1.0);
      continue;
    }

    // 角度（ラジアン）の計算: 直進時 (angle = 0) となるよう Math.PI から減算
    const cosAngle = Math.min(Math.max(dot / (mag1 * mag2), -1), 1);
    const angle = Math.PI - Math.acos(cosAngle);

    // 距離: 向きを比べた範囲の半分 (手前の点・先の点までの道のり)。セグメントの長さによらず一定にする
    const distance = VIEW_HALF_WINDOW_M;

    if (distance > 0) {
      const curv = angle / distance;
      const currentHighway = firstSeg.highway;
      scores.push(curvature_ratio(curv, currentHighway, primary_highway));
    } else {
      console.warn("距離が0以下のため、視界スコアを最大値に設定します。");
      scores.push(1.0);
    }
  }

  if (scores.length === 0) return 1.0;
  //scoresから平均値を計算する
  const aveScore = scores.reduce((sum, val) => sum + val, 0) / scores.length;
  // 配列の中から最小値（一番低いスコア＝一番急なカーブ）を取得
  const minScore = Math.min(...scores);

  const score=(minScore+aveScore)/2

  return score; //後に日本の道路設計基準よりスコア調整する予定
}

/**
 * 視界スコア・道の曲率計算
 *
 * 道路構造令 第15条の最小曲線半径 (縮小値) を、道路の種類ごとの基準の半径とする。
 * 日本の OSM では trunk = 一般国道、primary = 主要地方道、secondary = 一般の県道 (motorway が高速道路) なので、
 * 市街地の一般道の設計速度 (60km/h → 120m、50km/h → 80m) に合わせている。
 * スコアは「基準の半径以上なら 1、それよりきついカーブは R / 基準の半径」。
 * 例: 基準 120m の道で半径 60m のカーブは 0.5、30m のカーブは 0.25
 *
 * @param {number} curv
 * @param {string | undefined} highway
 * @param {string | undefined} primary_highway
 * @returns {number}
 */
function curvature_ratio(curv, highway,primary_highway) {
  let standard_curv=0;

  switch (highway) {
    case "motorway":
       standard_curv=1/570; // 高速道路(歩行者・自転車禁止)
        break;
      case "trunk":
      standard_curv=1/120; // 一般国道 (日本の OSM の trunk)。設計速度 60km/h 相当
      break;
    case "primary":
      standard_curv=1/120; // 主要地方道。設計速度 60km/h 相当
      break;
    case "secondary":
      standard_curv=1/80; // 一般の県道。設計速度 50km/h 相当
      break;
    case "tertiary":
      standard_curv=1/80;
      break;
    case "unclassified":
      standard_curv=1/50;
      break;
    case "residential":
    case "service":
    case "track":
      standard_curv=1/30;
      break;
    default:
      switch (primary_highway) {
        case "motorway":
          standard_curv=1/570; // 高速道路(歩行者・自転車禁止)
          break;
        case "trunk":
          standard_curv=1/120; // 一般国道 (日本の OSM の trunk)。設計速度 60km/h 相当
          break;
        case "primary":
          standard_curv=1/120; // 主要地方道。設計速度 60km/h 相当
          break;
        case "secondary":
          standard_curv=1/80; // 一般の県道。設計速度 50km/h 相当
          break;
        case "tertiary":
          standard_curv=1/80;
          break;
        case "unclassified":
          standard_curv=1/50;
          break;
        case "residential":
        case "service":
        case "track":
          standard_curv=1/30;
          break;
        default:
          standard_curv = 1/30; //safe fallback (ゼロ除算防止)
          break;
        }
      }
  // 基準の半径以上のカーブは満点。基準よりきついカーブだけ、半径の比 (R / 基準の半径) で減点する
  // (曲率は 1/R なので、R / 基準の半径 = 基準の曲率 / 曲率)
  if (curv <= 0) return 1.0;
  const score=standard_curv/curv;
  return Math.min(1.0, Math.max(0.0, score));
}