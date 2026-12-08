import type { CacheManager } from ".";

export class TableCache<Query, Data> implements CacheManager<Query, Data> {
  /** 読み込んだメッシュをメモリにも持っておく (探索のたびにファイルを読み直さないため) */
  private memoryCache = new Map<Query, Data>();

  constructor(
    private maxMemoryMeshes: number
  ) { }

  async save(mesh: Query, data: Data) {
    this.memoryCache.delete(mesh);
    this.memoryCache.set(mesh, data);
    while (this.memoryCache.size > this.maxMemoryMeshes) {
      const oldest = this.memoryCache.keys().next().value;
      if (oldest === undefined) break;
      this.memoryCache.delete(oldest);
    }
  }

  async read(mesh: Query): Promise<Data | null> {
    return this.memoryCache.get(mesh) ?? null;
  }
}