import { expect, test, vi } from "vitest";
import type { Boundary } from "../../src/lib/osm/boundary";
import { boundaryCacheKey } from "../../src/lib/osm/boundary";
import { createOsmDataFetcher } from "../../src/lib/osm";
import type { CacheManager } from "$lib/utils/cache";

const BOUNDARY: Boundary = {
  minLat: 0 / 64,
  minLng: 0 / 64,
  maxLat: 2 / 64,
  maxLng: 2 / 64,
};
const CACHED_BOUNDARY: Boundary[] = [
  { minLat: 0 / 64, minLng: 0 / 64, maxLat: 1 / 64, maxLng: 1 / 64 },
  { minLat: 1 / 64, minLng: 0 / 64, maxLat: 2 / 64, maxLng: 1 / 64 },
];
const UNCACHED_BOUNDARY: Boundary[] = [
  { minLat: 0 / 64, minLng: 1 / 64, maxLat: 1 / 64, maxLng: 2 / 64 },
  { minLat: 1 / 64, minLng: 1 / 64, maxLat: 2 / 64, maxLng: 2 / 64 },
];
const EXTERNAL = "https://external.example.test/api";

function memoryCache(initial: Boundary[] = []) {
  const entries = new Map<string, App.OSMData>(initial.map((b) => [boundaryCacheKey(b), { elements: [] }]));
  const manager: CacheManager<Boundary, App.OSMData> = {
    read: vi.fn(async (b: Boundary) => entries.get(boundaryCacheKey(b)) ?? null),
    save: vi.fn(async (b: Boundary, data: App.OSMData) => {
      entries.set(boundaryCacheKey(b), data);
    }),
  };
  return manager;
}

function emptyFetch() {
  return vi.fn(async (_endpoint: string, _boundaries: Boundary[]): Promise<App.OSMData> => ({ elements: [] }));
}

type Fetch = (endpoint: string, boundaries: Boundary[]) => Promise<App.OSMData>;

function makeFetcher(cache: CacheManager<Boundary, App.OSMData>, fetch: Fetch, maxCells = 512) {
  return createOsmDataFetcher({
    selfEndpoint: null,
    externalEndpoint: EXTERNAL,
    caches: [cache],
    createFetcher: () => ({
      fetch: (boundaries: Boundary[]) => boundaries.length === 0
        ? Promise.resolve({ elements: [] })
        : fetch(EXTERNAL, boundaries),
    }),
    maxCells,
  });
}

test("キャッシュ済みセルを読んで未キャッシュセルだけを取得する", async () => {
  const cache = memoryCache(CACHED_BOUNDARY);
  const fetch = emptyFetch();

  const data = await makeFetcher(cache, fetch).fetch(BOUNDARY);

  expect(cache.read).toHaveBeenCalledTimes(4);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe(EXTERNAL);
  expect(fetch.mock.calls[0][1]).toEqual(UNCACHED_BOUNDARY);
  expect(cache.save).toHaveBeenCalledTimes(2);
  for (const b of UNCACHED_BOUNDARY) {
    expect(cache.save).toHaveBeenCalledWith(b, { elements: [] });
  }
  expect(data).toEqual({ elements: [] });
});

test("取得結果の無いセルも空データとしてキャッシュする", async () => {
  const cache = memoryCache();
  const fetch = emptyFetch();

  await makeFetcher(cache, fetch).fetch(BOUNDARY);

  expect(cache.save).toHaveBeenCalledTimes(4);
  for (const b of [...CACHED_BOUNDARY, ...UNCACHED_BOUNDARY]) {
    expect(cache.save).toHaveBeenCalledWith(b, { elements: [] });
  }
});

test("read が reject するとそのエラーが伝わる", async () => {
  const cache: CacheManager<Boundary, App.OSMData> = {
    read: vi.fn().mockRejectedValue(new Error("boom")),
    save: vi.fn(),
  };
  const fetch = emptyFetch();

  await expect(makeFetcher(cache, fetch).fetch(BOUNDARY)).rejects.toThrow("boom");
  expect(fetch).not.toHaveBeenCalled();
});

test("fetch の失敗は throw する", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("Overpass API エラー: 429"));

  await expect(makeFetcher(memoryCache(), fetch).fetch(BOUNDARY)).rejects.toThrow("429");
});

test("同じ範囲の同時取得は 1 回にまとめる", async () => {
  let resolveFetch!: (data: App.OSMData) => void;
  const fetch = vi.fn(() => new Promise<App.OSMData>((resolve) => { resolveFetch = resolve; }));
  const fetcher = makeFetcher(memoryCache(), fetch);

  const first = fetcher.fetch(BOUNDARY);
  const second = fetcher.fetch(BOUNDARY);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetch).toHaveBeenCalledTimes(1);

  resolveFetch({ elements: [] });
  await Promise.all([first, second]);
});

test("進行中の取得が覆うセルは再 fetch しない", async () => {
  const outer: Boundary = { minLat: 0, minLng: 0, maxLat: 2 / 64, maxLng: 2 / 64 };
  const inner: Boundary = { minLat: 0, minLng: 0, maxLat: 1 / 64, maxLng: 1 / 64 };
  let resolveFetch!: (data: App.OSMData) => void;
  const fetch = vi.fn(() => new Promise<App.OSMData>((resolve) => { resolveFetch = resolve; }));
  const fetcher = makeFetcher(memoryCache(), fetch);

  const outerRun = fetcher.fetch(outer);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetch).toHaveBeenCalledTimes(1);

  const innerRun = fetcher.fetch(inner);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetch).toHaveBeenCalledTimes(1);

  resolveFetch({ elements: [] });
  await Promise.all([outerRun, innerRun]);
});

test("重なる範囲でも重複セルは 1 回しか fetch しない", async () => {
  const lat: Boundary = { minLat: 0, minLng: 0, maxLat: 2 / 64, maxLng: 1 / 64 };
  const lng: Boundary = { minLat: 0, minLng: 0, maxLat: 1 / 64, maxLng: 2 / 64 };
  const resolvers: ((data: App.OSMData) => void)[] = [];
  const fetch = vi.fn((_endpoint: string, _boundaries: Boundary[]) =>
    new Promise<App.OSMData>((resolve) => { resolvers.push(resolve); }));
  const fetcher = makeFetcher(memoryCache(), fetch);

  const first = fetcher.fetch(lat);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = fetcher.fetch(lng);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1]).toEqual([
    { minLat: 0, minLng: 1 / 64, maxLat: 1 / 64, maxLng: 2 / 64 },
  ]);

  resolvers.forEach((resolve) => resolve({ elements: [] }));
  await Promise.all([first, second]);
});
