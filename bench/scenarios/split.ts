import { splitOSMData } from "../../src/lib/osm/osm-data";
import { divideBoundary } from "../../src/lib/osm/boundary";
import { fixtureBoundary, loadFixture } from "../lib/data";
import { clone, runContextIterations, summarizeContexts } from "../lib/harness";
import type { Scenario, ScenarioResult } from "./types";

/**
 * `splitOSMData` 単体を測る。
 *
 * キャッシュ保存側（新規セル / TTL 失効時）だけで走る処理なので、経路検索のたびに
 * 実行されるわけではない。`pipeline` シナリオと分けて追えるようにしている。
 *
 * 出力の重複やセル取りこぼしは、このシナリオでは検出できない。
 * 正しさの検証は `tests/osm-cache/split-osm-data.test.ts` の責務。
 */
export const splitScenario: Scenario = {
  name: "split",
  description: "splitOSMData 単体（キャッシュ保存時に 1 回だけ走る）",
  async run({ iterations, warmup }): Promise<ScenarioResult> {
    const fixture = loadFixture();
    const queries = divideBoundary(fixtureBoundary());
    const contexts = await runContextIterations({ warmup, iterations }, (ctx) => {
      // clone は測定対象ではないので measure の外で行う
      const data = clone(fixture);
      ctx.measure("splitOSMData", () => {
        splitOSMData(queries, [data]);
      });
    });
    const stages = summarizeContexts(contexts);
    return {
      scenario: "split",
      stages,
      total: stages.splitOSMData.median,
      info: {
        elements: fixture.elements.length,
        nodes: fixture.elements.filter((e) => e.type === "node").length,
        ways: fixture.elements.filter((e) => e.type === "way").length,
      },
    };
  },
};
