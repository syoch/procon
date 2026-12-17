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
  fetcher1: DataFetcher<Query[], Data1>,
  fetcher2: DataFetcher<Query[], Data2>,
  merger: (query: Query[], x: Data1, y: Data2) => Data,
): DataFetcher<Query[], Data> {
  async function instantFetch(queries: Query[]) {
    const query1 = queries.filter(condition);
    const query2 = queries.filter(q => !condition(q));
    const [cached1, cached2] = await Promise.all([
      fetcher1.instantFetch(query1),
      fetcher2.instantFetch(query2)
    ]);

    if (cached1 === null || cached2 === null) {
      return null;
    }
    return merger(queries, cached1, cached2);
  }

  async function fetch(queries: Query[]) {
    const query1 = queries.filter(condition);
    const query2 = queries.filter(q => !condition(q));
    const [data1, data2] = await Promise.all([
      fetcher1.fetch(query1),
      fetcher2.fetch(query2)
    ]);
    return merger(queries, data1, data2);
  }

  return {
    fetch,
    instantFetch
  }
}

export function ongoingDedupedFetcher<Query, Data, MergeResult>(
  fetcher: DataFetcher<Query[], Data>,
  merge: (x: Data[], y: Data | null) => MergeResult,
): DataFetcher<Query[], MergeResult> {
  const ongoingFetches = new Map<Query, Promise<Data>>();

  async function instantFetch(query: Query[]) {
    return merge([], await fetcher.instantFetch(query));
  }

  async function fetch(query: Query[]) {
    const ongoing = query.map(q => ongoingFetches.get(q));
    if (ongoing.every(p => p !== undefined)) {
      let ongoingData = await Promise.all(ongoing) as Data[];
      return merge(ongoingData, null);
    }
    const missingQueries = query.filter((q, i) => ongoing[i] === undefined);

    const promise = fetcher.fetch(missingQueries);
    const [data, ...ongoingData] = await Promise.all([
      (async () => {
        missingQueries.forEach(q => ongoingFetches.set(q, promise));
        try {
          let data = await promise;
          return data;
        } finally {
          missingQueries.forEach(q => ongoingFetches.delete(q));
        }
      })(),
      ...ongoing.filter(p => p !== undefined)
    ]);
    return merge(ongoingData, data);
  }

  return {
    fetch,
    instantFetch
  }
}

export function cachedArrayFetcher<Query, Data, FetchResult, MergeResult>(
  caches: CacheManager<Query, Data>[],
  fetcher: DataFetcher<Query[], FetchResult>,
  merge: (x: Data[], y: FetchResult | null) => MergeResult,
  transformForCache: (queries: Query[], data: FetchResult) => [Query, Data][]
): DataFetcher<Query[], MergeResult> {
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

  async function instantFetch(queries: Query[]) {
    const cachedData: Data[] = [];

    class CacheMissError extends Error { }

    try {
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
          throw new CacheMissError();
        }
      })()))
    } catch (e) {
      if (!(e instanceof CacheMissError)) {
        throw e;
      }
      return null;
    }


    const fetcherInstantData = await fetcher.instantFetch(queries);
    if (fetcherInstantData !== null) {
      return merge(cachedData, fetcherInstantData);
    }

    return merge(cachedData, null);
  }

  return {
    fetch,
    instantFetch
  }
}

export function mapFetcher<QueryFrom, DataFrom, QueryTo, DataTo>(
  fetcher: DataFetcher<QueryTo, DataTo>,
  mapQuery: (query: QueryFrom) => QueryTo,
  mapData: (query: QueryFrom, data: DataTo) => DataFrom
): DataFetcher<QueryFrom, DataFrom> {
  async function instantFetch(query: QueryFrom) {
    const data = await fetcher.instantFetch(mapQuery(query));
    if (data === null) {
      return null;
    }
    return mapData(query, data);
  }

  async function fetch(query: QueryFrom) {
    const data = await fetcher.fetch(mapQuery(query));
    return mapData(query, data);
  }

  return {
    fetch,
    instantFetch
  }
}