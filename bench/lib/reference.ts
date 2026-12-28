/**
 * マシン速度の基準測定。
 *
 * アプリのコードに依存しない固定仕事量の整数演算を測り、
 * 同じ環境での所要時間の目安として出力する。
 *
 * 仕事は次の性質を満たす。
 *
 * - 整数演算だけを使う。浮動小数点演算や `Math` は実装ごとに速さが変わる
 * - 少量の固定長テーブル以外は確保しない。ゴミ集めの時間が混ざらないようにする
 * - 事実上取られない分岐だけ置く。実行時間を揃えるため
 * - 仕事量を時間から逆算しない。遅い機械でも同じ回数だけ回す
 * - 戻り値を外へ出す。最適化で消えないようにする
 */
import { sampleRuns, summarize, type Samples } from "./harness";

/** テーブルは 4KB 程度に収めて、メモリの待ち時間が混ざらないようにする */
const TABLE_SIZE = 1024;
const TABLE_MASK = TABLE_SIZE - 1;

/** 1 回あたりのループ回数。開発機では 69ms ほど */
const ITERATIONS = 24_000_000;

/** 最初の数回は最適化前なので捨てる */
const WARMUP = 3;

/** 実測回数。中央値を使うので奇数にする */
const SAMPLES = 7;

export type ReferenceOptions = {
  /** ループ回数。テストだけが既定値を縮める */
  iterations?: number;
};

const table = new Int32Array(TABLE_SIZE);

/** 状態を初期値に戻す。毎回同じ状態から始めると回ごとの仕事量が揃う */
function resetTable(): void {
  for (let i = 0; i < TABLE_SIZE; i++) {
    // 乗算で散らした値を入れておく。0 だと次の演算が縮退する
    table[i] = ((i * 2654435761) | 0) || 1;
  }
}

/** 固定仕事量の整数演算。仕事量の検算にも使う */
export function runReferenceWork(iterations = ITERATIONS): number {
  resetTable();
  let a = table[0];
  let b = table[1];
  let sum = 0;
  for (let i = 0; i < iterations; i++) {
    const slot = i & TABLE_MASK;
    const v = table[slot];
    // 逐次依存の連鎖。各段が前の段の値を受け取るので並列化も枝分かれもしない
    a = (a ^ (a << 13)) | 0;
    a = (a ^ (a >>> 17)) | 0;
    a = (a ^ (a << 5)) | 0;
    a = (a + v) | 0;
    table[slot] = a;
    b = (b + a) | 0;
    sum = (sum ^ (a - b)) | 0;
    // 事実上取られない分岐。命令の混合に 1 つだけ足す。取られても結果は変わらない
    if (a === 0) sum = (sum + 1) | 0;
  }
  return sum;
}

/** マシン速度の基準を 1 回測る */
export async function measureReference(options: ReferenceOptions = {}): Promise<Samples> {
  const iterations = options.iterations ?? ITERATIONS;
  const runs = await sampleRuns(
    () => {},
    () => {
      void runReferenceWork(iterations);
    },
    { warmup: WARMUP, iterations: SAMPLES },
  );
  return summarize(runs.slice(WARMUP));
}
