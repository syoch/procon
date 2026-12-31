import { beforeEach, describe, expect, test, vi } from "vitest";

import type { Boundary } from "../../src/lib/osm/boundary";
import type { CacheManager } from "$lib/utils/cache";
import { createOsmDataFetcher } from "../../src/lib/osm";

const { env } = vi.hoisted(() => ({
    env: {} as Record<string, string | undefined>,
}));

vi.mock("$env/dynamic/private", () => ({ env }));

const SELF = "http://127.0.0.1:3001/api/interpreter";
const FALLBACK = "https://overpass.example.test/api";

// カバレッジの境界を 1/64° から意図的にずらし、セルを跨がせる
const COVERAGE = "0,0,37.43,180";
const CELL: Boundary = { minLat: 37.421875, minLng: 138.84375, maxLat: 37.4375, maxLng: 138.859375 };
const INSIDE_CELL: Boundary = { minLat: 37.0, minLng: 138.0, maxLat: 37.015625, maxLng: 138.015625 };

type Call = { endpoint: string; boundaries: Boundary[] };
type Fetch = (endpoint: string, boundaries: Boundary[]) => Promise<App.OSMData>;

function fakeFetch(): { fetch: Fetch; calls: Call[] } {
    const calls: Call[] = [];
    const fetch: Fetch = async (endpoint, boundaries) => {
        if (boundaries.length === 0) {
            return { elements: [] };
        }
        calls.push({ endpoint, boundaries });
        const lat = endpoint === SELF ? 37.005 : 37.43;
        return {
            elements: [
                { type: "way", id: 101, nodes: [11], tags: { highway: "residential" } },
                { type: "node", id: 11, lat, lon: 138.85 },
            ],
        };
    };
    return { fetch, calls };
}

beforeEach(() => {
    env.OVERPASS_ENDPOINT = FALLBACK;
    env.OSM_SELF_HOSTED_ENDPOINT = SELF;
    env.OSM_SELF_HOSTED_COVERAGE = COVERAGE;
});

describe("カバレッジ境界をまたぐセル", () => {
    test("跨ぐセルは丸ごと外部へ送られ、そのセルがキャッシュされる", async () => {
        const { fetch, calls } = fakeFetch();
        const saved: { bound: Boundary; data: App.OSMData }[] = [];
        const cache: CacheManager<Boundary, App.OSMData> = {
            read: vi.fn().mockResolvedValue(null),
            save: vi.fn(async (bound: Boundary, data: App.OSMData) => {
                saved.push({ bound, data });
            }),
        };
        const fetcher = createOsmDataFetcher({
            selfEndpoint: SELF,
            externalEndpoint: FALLBACK,
            caches: [cache],
            createFetcher: (endpoint) => ({ fetch: (boundaries) => fetch(endpoint, boundaries) }),
        });

        await fetcher.fetch(CELL);

        expect(calls.some((c) => c.endpoint === SELF)).toBe(false);
        expect(calls).toEqual([{ endpoint: FALLBACK, boundaries: [CELL] }]);
        expect(saved).toHaveLength(1);
        expect(saved[0].bound).toEqual(CELL);
        expect(saved[0].data.elements.map((e) => e.id).sort((a, b) => a - b)).toEqual([11, 101]);
    });

    test("完全に内のセルは自前から取り、キャッシュする", async () => {
        const { fetch, calls } = fakeFetch();
        const saveCache = vi.fn();
        const cache: CacheManager<Boundary, App.OSMData> = { read: vi.fn().mockResolvedValue(null), save: saveCache };
        const fetcher = createOsmDataFetcher({
            selfEndpoint: SELF,
            externalEndpoint: FALLBACK,
            caches: [cache],
            createFetcher: (endpoint) => ({ fetch: (boundaries) => fetch(endpoint, boundaries) }),
        });

        await fetcher.fetch(INSIDE_CELL);

        expect(calls).toEqual([{ endpoint: SELF, boundaries: [INSIDE_CELL] }]);
        expect(saveCache).toHaveBeenCalledTimes(1);
        expect(saveCache.mock.calls[0][0]).toEqual(INSIDE_CELL);
    });

    test("同一セルへの並行取得は self 側でも in-flight 重複排除される", async () => {
        const { fetch, calls } = fakeFetch();
        const cache: CacheManager<Boundary, App.OSMData> = { read: vi.fn().mockResolvedValue(null), save: vi.fn() };
        const fetcher = createOsmDataFetcher({
            selfEndpoint: SELF,
            externalEndpoint: FALLBACK,
            caches: [cache],
            createFetcher: (endpoint) => ({ fetch: (boundaries) => fetch(endpoint, boundaries) }),
        });

        await Promise.all([fetcher.fetch(INSIDE_CELL), fetcher.fetch(INSIDE_CELL)]);

        expect(calls).toEqual([{ endpoint: SELF, boundaries: [INSIDE_CELL] }]);
    });
});
