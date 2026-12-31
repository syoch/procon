import { setTimeout as sleep } from "node:timers/promises";

import type { OsmDataFetcher } from "../../src/lib/osm";
import type { Boundary } from "../../src/lib/osm/boundary";
import { trimOSMData } from "../../src/lib/osm/osm-data";
import { fixtureBoundary, loadFixture } from "./data";
import { clone } from "./harness";

export type MockFetchTiming = {
  /** 呼び出しから解決までの固定待ち時間 [ms] */
  fixedWaitMs: number;
  /** シミュレーションする回線速度 [bps] */
  lineSpeedBps: number;
};

export type MockOSMFetcherOptions = MockFetchTiming & {
  /** 応答に使うフィクスチャ。省略時は OSM_CACHE_DIR から読み込む */
  data?: App.OSMData;
  /** フィクスチャが覆う領域。省略時はセルファイル名から求める */
  boundary?: Boundary;
};

/** JSON 文字数に一定速度の回線の転送時間を掛ける [ms]。1 文字 = 8 bit とする */
export function mockTransferTimeMs(jsonLength: number, lineSpeedBps: number): number {
  return (jsonLength * 8 * 1000) / lineSpeedBps;
}

/**
 * フィクスチャを元に返答する OSM fetcher。
 * 固定待ちに加え、返答の JSON 文字数と回線速度から決まる時間だけ待って解決する。
 */
export function createMockOSMFetcher({
  fixedWaitMs,
  lineSpeedBps,
  data = loadFixture(),
  boundary = fixtureBoundary(),
}: MockOSMFetcherOptions): OsmDataFetcher {
  if (lineSpeedBps <= 0) {
    throw new Error("lineSpeedBps は正の値で指定してください");
  }
  const fixture = trimOSMData(clone(data), boundary);
  return {
    async fetch(query: Boundary): Promise<App.OSMData> {
      const wait = sleep(fixedWaitMs);
      const retval = trimOSMData(clone(fixture), query);
      const transferMs = mockTransferTimeMs(JSON.stringify(retval).length, lineSpeedBps);
      await wait;
      await sleep(transferMs);
      return retval;
    },
  };
}
