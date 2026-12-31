import { setTimeout as sleep } from "node:timers/promises";

import type { CacheManager } from "../../src/lib/utils/cache";

export type DelayedCacheOptions = {
  /** read の固定遅延 [ms] */
  readMs: number;
  /** save の固定遅延 [ms] */
  saveMs: number;
};

/** 読み書きに固定遅延を挟む CacheManager */
export function delayedCache<Query, Data>(
  cache: CacheManager<Query, Data>,
  { readMs, saveMs }: DelayedCacheOptions,
): CacheManager<Query, Data> {
  return {
    async read(query) {
      await sleep(readMs);
      return cache.read(query);
    },
    async save(query, data) {
      await sleep(saveMs);
      await cache.save(query, data);
    },
  };
}
