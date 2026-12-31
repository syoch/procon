/**
 * 結果 JSON の型。
 *
 * @ref README.md#結果-json
 */
import type { Samples, TimingTotals } from "./harness";

/** 1 件の測定値 */
export type Measurement = Samples;

/** シナリオごとの補足 */
export type ScenarioSummary = {
  scenario: string;
  /** 各段の中央値を足したもの [ms] */
  total: number;
  /** 実測イテレーション全体の user / sys / total [ms] */
  timing?: TimingTotals;
  info?: Record<string, string | number | boolean>;
};

/** bench が書き出す結果 JSON */
export type BenchReport = {
  /** 測定項目 ID -> 測定値 */
  measurements: Record<string, Measurement>;
  /** シナリオごとの補足 */
  results: ScenarioSummary[];
};
