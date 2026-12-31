import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createOsmDataFetcher } from "../../src/lib/osm/index";
import { getOsmFsCache } from "../../src/lib/osm/cache";
import { divideBoundary, type Boundary } from "../../src/lib/osm/boundary";
import { fixtureBoundary, listFixtureCells, readFixtureCell } from "../lib/data";
import { runContextIterations, summarizeContexts } from "../lib/harness";
import type { Scenario, ScenarioResult } from "./types";

/**
 * ファイルキャッシュが全てヒットした状態での OSM 取得を測る。
 *
 * これは本番の「キャッシュ読取」側で、1 検索あたりにファイル I/O がここに出る。
 *
 * `getOsmFsCache` は最初の呼び出しで `OSM_CACHE_DIR` を読む。
 * このシナリオではプロセス環境を差し替えてから `read` する。
 */
export const cacheReadScenario: Scenario = {
  name: "cache-read",
  description: "ファイルキャッシュが全ヒットした状態での OSM 取得（キャッシュ読取側）",
  async run({ iterations, warmup }): Promise<ScenarioResult> {
    const boundary = fixtureBoundary();
    const cellCount = divideBoundary(boundary).length;

    // 実キャッシュと同じセル構成を一時ディレクトリに用意する。
    // `read` は見つからないセルを null に変換する。
    // セルが揃っていれば Overpass 取得に到達せず、キャッシュだけで終わる。
    const cacheDir = mkdtempSync(join(tmpdir(), "procon-bench-cache-"));
    for (const cell of listFixtureCells()) {
      writeFileSync(join(cacheDir, cell), JSON.stringify(readFixtureCell(cell)), "utf-8");
    }
    const previousCacheDir = process.env.OSM_CACHE_DIR;
    process.env.OSM_CACHE_DIR = cacheDir;
    const cacheManager = getOsmFsCache();

    const notExpectedToFetch = async (boundaries: Boundary[]): Promise<App.OSMData> => {
      if (boundaries.length === 0) return { elements: [] };
      throw new Error("キャッシュが効いていない: Overpass 取得に到達した");
    };

    const fetcher = createOsmDataFetcher({
      selfEndpoint: null,
      externalEndpoint: "https://bench.invalid/api",
      caches: [cacheManager],
      createFetcher: () => ({ fetch: notExpectedToFetch }),
    });
    let elementCount = 0;

    const contexts = await runContextIterations({ warmup, iterations }, (ctx) =>
      ctx.measureAsync("requireOSMData", async () => {
        const data = await fetcher.fetch(boundary);
        elementCount = data.elements.length;
      }),
    );

    if (previousCacheDir === undefined) delete process.env.OSM_CACHE_DIR;
    else process.env.OSM_CACHE_DIR = previousCacheDir;
    rmSync(cacheDir, { recursive: true, force: true });

    const stages = summarizeContexts(contexts);
    return {
      scenario: "cache-read",
      stages,
      // 段名は本番の計測名に合わせて requireOSMData にする
      total: stages.requireOSMData.median,
      info: { cellCount, elementCount, mode: "cache-hit" },
    };
  },
};
