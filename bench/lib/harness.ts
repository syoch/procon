/**
 * 計測ハーネスの共通部品。
 *
 * CPU の揺れを抑えるため RequestContext と中央値を使う。
 * シナリオは RequestContext.measure / measureAsync で段を計測する。
 *
 * @ref README.md#出力の読み方
 */

import type { RecordingBackend } from "../../src/lib/tracing";
import { RequestContext } from "../../src/lib/tracing/requestContext";

export type Samples = {
  /** 実測した回の中央値 [ms] */
  median: number;
  /** 最小値 [ms] */
  min: number;
  /** 最大値 [ms] */
  max: number;
  /** 測定回数（暖機した回を除く） */
  iterations: number;
  /** 実測した総時間 [ms] */
  total: number;
};

export function summarize(samples: number[]): Samples {
  if (samples.length === 0) {
    return { median: NaN, min: NaN, max: NaN, iterations: 0, total: NaN };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    iterations: sorted.length,
    total: sorted.reduce((a, b) => a + b, 0),
  };
}

export type MeasureOptions = {
  /** 暖機。この回数分は結果に含めない */
  warmup: number;
  /** 実測回数 */
  iterations: number;
};

const noopBackend: RecordingBackend = {
  insertRequest: () => undefined,
  finishRequest: () => {},
  insertLogLine: () => {},
};

/** トレース DB へ書かない計測コンテキストを作る */
export function createBenchContext(): RequestContext {
  return new RequestContext(new Date(), "BENCH", "bench://local", noopBackend);
}

/**
 * 指定回数 run し、暖機ぶんを除いた RequestContext を返す。
 * 1 回ごとに新しいコンテキストを作る。
 */
export async function runContextIterations(
  { warmup, iterations }: MeasureOptions,
  fn: (ctx: RequestContext, i: number) => void | Promise<void>,
): Promise<RequestContext[]> {
  const contexts: RequestContext[] = [];
  for (let i = 0; i < warmup + iterations; i++) {
    const ctx = createBenchContext();
    await fn(ctx, i);
    if (i >= warmup) contexts.push(ctx);
  }
  return contexts;
}

export type TimingTotals = {
  /** 実測イテレーション全体のユーザー CPU 時間 [ms] */
  user: number;
  /** 実測イテレーション全体のシステム CPU 時間 [ms] */
  system: number;
  /** 実測イテレーション全体の経過時間 [ms] */
  total: number;
};

/** 暖機を除いた RequestContext の CPU 時間と経過時間を合計する */
export function summarizeTimingTotals(contexts: RequestContext[]): TimingTotals {
  let user = 0;
  let system = 0;
  let total = 0;
  for (const ctx of contexts) {
    for (const entry of ctx.measuredEntries) {
      user += entry.userDuration / 1000;
      system += entry.systemDuration / 1000;
      total += entry.endTime - entry.startTime;
    }
  }
  return { user, system, total };
}

/** 暖機を除いた RequestContext の計測値を段ごとに中央値集計する */
export function summarizeContexts(contexts: RequestContext[]): Record<string, Samples> {
  const byName = new Map<string, number[]>();
  for (const ctx of contexts) {
    for (const entry of ctx.measuredEntries) {
      const list = byName.get(entry.name);
      if (list === undefined) byName.set(entry.name, [entry.endTime - entry.startTime]);
      else list.push(entry.endTime - entry.startTime);
    }
  }
  const stages: Record<string, Samples> = {};
  for (const [name, samples] of byName) stages[name] = summarize(samples);
  return stages;
}

/** 再帰的に deeply copy する。グラフは破壊されるので毎回の clone に必須 */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
