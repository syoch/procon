import type { CacheManager } from ".";

export class TableCache<Query, Data> implements CacheManager<Query, Data> {
  /** 読み込んだメッシュをメモリにも持っておく (探索のたびにファイルを読み直さないため) */
  private memoryCache = new Map<string, Data>();

  constructor(
    private maxMemoryMeshes: number,
    private toCacheKey: (query: Query) => string
  ) { }

  async save(query: Query, data: Data) {
    const key = this.toCacheKey(query);
    this.memoryCache.delete(key);
    this.memoryCache.set(key, data);
    while (this.memoryCache.size > this.maxMemoryMeshes) {
      const oldest = this.memoryCache.keys().next().value;
      if (oldest === undefined) break;
      this.memoryCache.delete(oldest);
    }
  }

  async read(query: Query): Promise<Data | null> {
    const key = this.toCacheKey(query);
    return this.memoryCache.get(key) ?? null;
  }
}