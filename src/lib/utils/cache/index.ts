export { TableCache } from "./ramTableCache";

/**
 * 単一のキャッシュを管理するオブジェクトを表すインタフェース
 * Query はキャッシュのキーであり、データソースへの fetch 時にも使われる。
 * そのため、ハッシュ値などのように、キャッシュのキーとしては十分だが、データソースへの fetch には使えないような型は使えない。
 */
export interface CacheManager<Query, Data> {
  save: (query: Query, map: Data) => Promise<void>;
  read: (query: Query) => Promise<Data | null>;
};

/**
 * データを取得する関数の型
 */
export interface DataFetcher<Query, Data> {
  // 基底 fetch() とキャッシュの両方からデータを取得する
  fetch: (query: Query) => Promise<Data>;

  // キャッシュのみからデータを取得する。キャッシュに無ければ null を返す
  instantFetch: (query: Query) => Promise<Data | null>;
}

/**
 * 複数の cacheManager を用いて Fetcher を作成する
 * @param cacheManagers 参照順に並んだ cachedManager の配列
 * @param fetcher 外部サイトなどからデータを取得する関数
 * @returns キャッシュが適応された Fetcher
 */
export function cachedFetcher<Query, Data>(
  cacheManagers: CacheManager<Query, Data>[],
  fetcher: DataFetcher<Query, Data>
) {
  return {
    async fetch(query: Query) {
      for (const cacheManager of cacheManagers) {
        const cached = await cacheManager.read(query);
        if (cached !== null) {
          return cached;
        }
      }
      const data = await fetcher.fetch(query);
      for (const cacheManager of cacheManagers) {
        await cacheManager.save(query, data);
      }
      return data;
    },
    async instantFetch(query: Query) {
      for (const cacheManager of cacheManagers) {
        const cached = await cacheManager.read(query);
        if (cached !== null) {
          return cached;
        }
      }
      return await fetcher.instantFetch(query);
    }
  }
}
