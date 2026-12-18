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
export interface Fetcher<Query, Data> {
  fetch: (query: Query) => Promise<Data>;
}

/** キャッシュのみからデータを取得できる Fetcher */
export interface DataFetcher<Query, Data> extends Fetcher<Query, Data> {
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
  async function instantFetch(query: Query) {
    for (const cacheManager of cacheManagers) {
      const cached = await cacheManager.read(query);
      if (cached !== null) {
        return cached;
      }
    }
    return await fetcher.instantFetch(query);
  }

  async function fetch(query: Query) {
    const cached = await instantFetch(query);
    if (cached !== null) {
      return cached;
    }

    const data = await fetcher.fetch(query);
    for (const cacheManager of cacheManagers) {
      await cacheManager.save(query, data);
    }
    return data;
  }
  return {
    fetch,
    instantFetch
  }
}

export function switchFetcher<Query, Data1, Data2, Data>(
  condition: (query: Query) => boolean,
  fetcher1: Fetcher<Query[], Data1>,
  fetcher2: Fetcher<Query[], Data2>,
  merger: (query: Query[], x: Data1, y: Data2) => Data,
): Fetcher<Query[], Data> {
  async function fetch(queries: Query[]) {
    const query1 = queries.filter(condition);
    const query2 = queries.filter(q => !condition(q));
    const [data1, data2] = await Promise.all([
      fetcher1.fetch(query1),
      fetcher2.fetch(query2)
    ]);
    return merger(queries, data1, data2);
  }

  return { fetch };
}

export function ongoingDedupedFetcher<Query, Data, MergeResult>(
  fetcher: Fetcher<Query[], Data>,
  merge: (x: Data[], y: Data | null) => MergeResult,
  toKey: (query: Query) => string = (query) => String(query),
): Fetcher<Query[], MergeResult> {
  const ongoingFetches = new Map<string, Promise<Data>>();

  async function fetch(query: Query[]) {
    const keys = query.map(toKey);
    const ongoing = keys.map(key => ongoingFetches.get(key));
    if (ongoing.every(p => p !== undefined)) {
      const ongoingData = await Promise.all(ongoing) as Data[];
      return merge(ongoingData, null);
    }
    const missingQueries = query.filter((_, i) => ongoing[i] === undefined);
    const missingKeys = missingQueries.map(toKey);

    const promise = fetcher.fetch(missingQueries);
    const [data, ...ongoingData] = await Promise.all([
      (async () => {
        missingKeys.forEach(key => ongoingFetches.set(key, promise));
        try {
          return await promise;
        } finally {
          // 同じキーに別の取得が登録されていても、それを消さない
          missingKeys.forEach(key => {
            if (ongoingFetches.get(key) === promise) ongoingFetches.delete(key);
          });
        }
      })(),
      ...ongoing.filter(p => p !== undefined)
    ]);
    return merge(ongoingData, data);
  }

  return { fetch };
}

export function cachedArrayFetcher<Query, Data, FetchResult, MergeResult>(
  caches: CacheManager<Query, Data>[],
  fetcher: Fetcher<Query[], FetchResult>,
  merge: (x: Data[], y: FetchResult | null) => MergeResult,
  transformForCache: (queries: Query[], data: FetchResult) => [Query, Data][]
): Fetcher<Query[], MergeResult> {
  async function fetch(queries: Query[]) {
    const queriesToFetch: Query[] = []
    const cachedData: Data[] = [];

    await Promise.all(queries.map(query => (async () => {
      let cached = null;
      for (const cache of caches) {
        cached = await cache.read(query);
        if (cached !== null) {
          cachedData.push(cached);
          break;
        }
      }
      if (cached === null) {
        queriesToFetch.push(query);
      }
    })()))

    if (queriesToFetch.length === 0) {
      return merge(cachedData, null);
    }

    const fetchedData = await fetcher.fetch(queriesToFetch);

    const dataForCache = transformForCache(queriesToFetch, fetchedData);
    await Promise.all(dataForCache.flatMap(([query, data]) =>
      caches.map(cache =>
        cache.save(query, data)
      )
    ));

    const mergedData = merge(cachedData, fetchedData);
    return mergedData;
  }

  return { fetch };
}

export function mapFetcher<QueryFrom, DataFrom, QueryTo, DataTo>(
  fetcher: Fetcher<QueryTo, DataTo>,
  mapQuery: (query: QueryFrom) => QueryTo,
  mapData: (query: QueryFrom, data: DataTo) => DataFrom
): Fetcher<QueryFrom, DataFrom> {
  async function fetch(query: QueryFrom) {
    const data = await fetcher.fetch(mapQuery(query));
    return mapData(query, data);
  }

  return { fetch };
}