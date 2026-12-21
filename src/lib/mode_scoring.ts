/**
 * 移動モードごとのスコア (幅員スコア・混在スコア) の定義
 *
 * cost_calculator.js のスコアは全モード共通で、タグが無い道では幅員スコアも混在スコアも highway 種別から推定していた。
 * 特に混在スコア (calculateMixScore) は、歩行者・自転車にとって最も安全な歩行者専用の道 (footway / cycleway / path / steps) を
 * 0.1 (最も危険) と評価していた (switch に無い種別の default 分岐に落ちるため)。徒歩・自転車ではこれが逆になる。
 * また幅員スコアと混在スコアは相関が強く (どちらも幹線ほど高い)、徒歩で重みを幅員だけ・混在だけにしても
 * 長岡駅→見附駅で同じ経路になった (一致率 1.00。完全に同じ値ではなく、15 種のうち 12 種で値は異なる)。
 * ここではモードごとに次のように分ける。
 *
 * - 幅員スコア: 幅が分かる道 (国土地理院の幅員区分で約 9 割) は実際の幅で決める。
 *   境目は国土地理院の幅員区分 (3m / 5.5m / 13m) と、道路構造令の車線の幅に合わせる
 *   (車線の幅 3.0〜3.25m なので 2 車線で 5.5m 以上、1 車線の道路の車道は標準 4m・やむを得ない場合 3m)。
 *   幅が分からない道は従来どおり highway 種別から推定する
 * - 混在スコア: 「何から分かれているのが安全か」をモードごとに変える。
 *   徒歩は車から、自転車は速い車から、車系は歩行者・自転車から分かれているほど高い。
 *   幅が分かる道は「幅員クラス × 歩道の有無」で決める。幅の境目は 3.0m / 5.5m とする
 *   (車両制限令 第5条・第6条の対面通行 5.5m・一方通行 3.0m)。
 *   幅が分からない道は、歩道タグ (sidewalk、付与率は延長の約 0.5%) と highway 種別から推定する
 *
 * 幅員クラスの値は統計ではなく、次の原理から決める。
 * - 幅が広い道ほど歩道が整っている (歩行者・自転車と分離されている)
 * - 狭い道ほど車が遅い (自転車には比較的安全)
 * - 歩道が無い道の値は、下の highway 種別の表の値を目安にする (対応する種別が無い幅員クラスは中間に置く)
 * - 歩道がある道は、歩道が無い道より高い場合がある (同じ値の行もある)
 * pnpm bench:modes で経路を見ながら調整する。@ref bench/README.md の「モードごとの経路差の比較」
 *
 * 参考: 道路構造令 第5条 (車線の幅員) https://laws.e-gov.go.jp/law/345CO0000000320
 * 参考: 車両制限令 第5条・第6条 (幅 2.5m の車両の通れる幅) https://laws.e-gov.go.jp/law/336CO0000000265
 */

import type z from "zod";
import { isKnownWidth } from "./road_width";
import type { profileSchema } from "../routes/api/path-find/query";

/**
 * 幅員クラスの段から、幅が当てはまる段を選ぶ
 * 幅が minWidth 以上の段のうち minWidth が最も大きい段を返す (並び順には依存しない)。どの段にも届かなければ minWidth が最も小さい段
 */
function matchWidthStep<T extends { minWidth: number }>(steps: readonly T[], width: number): T | undefined {
  let matched: T | undefined;
  let lowest: T | undefined;
  for (const step of steps) {
    if (width >= step.minWidth && (!matched || step.minWidth > matched.minWidth)) matched = step;
    if (!lowest || step.minWidth < lowest.minWidth) lowest = step;
  }
  return matched ?? lowest;
}

/**
 * 幅員スコアを求める。このモードに定義が無いか、幅が分からない場合は undefined (従来の計算に任せる)
 *
 * @param width 区間の平均の幅 [m] (幅不明なら undefined)
 */
export function scoreWidth(profile: z.infer<typeof profileSchema>, width: number | undefined): number | undefined {
  if (!profile.widthScoring || !isKnownWidth(width)) return undefined;
  return matchWidthStep(profile.widthScoring, width)?.score;
}

/** 歩道タグが歩道の存在を示すか (none / no は歩道なし) */
function hasSidewalk(sidewalk: string | undefined): boolean {
  return !!sidewalk && sidewalk !== "none" && sidewalk !== "no";
}

/**
 * 混在スコアを求める。幅が分かる道は「幅員クラス × 歩道の有無」で決める
 * 幅が分からない道は highway 種別で推定する。歩道があると分かる道と、このモードに highway の定義が無い場合は undefined (従来の計算に任せる)
 *
 * @param sidewalk 区間で最も多い sidewalk タグの値
 * @param highway 区間で最も多い highway 種別
 * @param width 区間の平均の幅 [m] (幅不明なら undefined)
 */
export function scoreMix(profile: z.infer<typeof profileSchema>, sidewalk: string | undefined, highway: string | undefined, width?: number): number | undefined {
  if (profile.mixScoringByWidth && isKnownWidth(width)) {
    const step = matchWidthStep(profile.mixScoringByWidth, width);
    if (step) return hasSidewalk(sidewalk) ? step.withSidewalk : step.withoutSidewalk;
  }
  if (!profile.mixScoringByHighway || hasSidewalk(sidewalk)) return undefined;
  return profile.mixScoringByHighway[highway ?? ""] ?? profile.mixScoringDefault;
}
