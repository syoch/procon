import type { Samples, TimingTotals } from "../lib/harness";

export type ScenarioContext = {
  /** 実測回数 */
  iterations: number;
  /** 暖機回数 */
  warmup: number;
};

export type ScenarioResult = {
  /** シナリオ名 */
  scenario: string;
  /** 段ごとの実測値。キーは段名 */
  stages: Record<string, Samples>;
  /** 各段の中央値を足したもの [ms] */
  total: number;
  /** 実測イテレーション全体の user / sys / total [ms] */
  timing?: TimingTotals;
  /** シナリオごとの補足情報（データ規模・グラフ規模など） */
  info?: Record<string, string | number | boolean>;
};

export type Scenario = {
  name: string;
  description: string;
  run(context: ScenarioContext): ScenarioResult | Promise<ScenarioResult>;
};