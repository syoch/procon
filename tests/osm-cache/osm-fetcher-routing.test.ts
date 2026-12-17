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
const JAPAN = "23.984375,122.875,45.625,154.015625";
const D = 1 / 64;

const inside: Boundary = { minLat: 37.421875, minLng: 138.84375, maxLat: 37.4375, maxLng: 138.859375 };
// divideBoundary が格子へスナップしたセル
const outside: Boundary = { minLat: 48.84375, minLng: 2.34375, maxLat: 48.875, maxLng: 2.375 };
const a: Boundary = { minLat: 0, minLng: 0, maxLat: D, maxLng: D };
const b: Boundary = { minLat: D, minLng: 0, maxLat: 2 * D, maxLng: D };

/** 要求されたセルの中心にノードを置く。trim で落ちないようにするため */
function midNode(id: number, boundaries: Boundary[]) {
    const cell = boundaries[0];
    return {
        type: "node",
        id,
        lat: (cell.minLat + cell.maxLat) / 2,
        lon: (cell.minLng + cell.maxLng) / 2,
    };
}
const ok = (elements: unknown[]) => ({ elements }) as App.OSMData;

type Call = { endpoint: string; boundaries: Boundary[] };

type Fetch = (endpoint: string, boundaries: Boundary[]) => Promise<App.OSMData>;

function fakeFetch(handler: (call: Call) => App.OSMData) {
    const calls: Call[] = [];
    const fetch: Fetch = async (endpoint, boundaries) => {
        if (boundaries.length === 0) {
            return { elements: [] };
        }
        const call = { endpoint, boundaries };
        calls.push(call);
        return handler(call);
    };
    return { fetch, calls };
}

function cache(): CacheManager<Boundary, App.OSMData> {
    return {
        read: vi.fn().mockResolvedValue(null),
        save: vi.fn(),
    };
}

function fetcher(fetch: Fetch) {
    return createOsmDataFetcher({
        selfEndpoint: env.OSM_SELF_HOSTED_ENDPOINT ?? null,
        externalEndpoint: FALLBACK,
        caches: [cache()],
        createFetcher: (endpoint) => ({ fetch: (boundaries) => fetch(endpoint, boundaries) }),
    });
}

beforeEach(() => {
    delete env.OVERPASS_ENDPOINT;
    delete env.OSM_SELF_HOSTED_ENDPOINT;
    delete env.OSM_SELF_HOSTED_COVERAGE;
});

describe("後方互換", () => {
    test("自前が未設定なら外部だけに 1 回投げる", async () => {
        env.OVERPASS_ENDPOINT = FALLBACK;
        const { fetch, calls } = fakeFetch((c) => ok([midNode(1, c.boundaries)]));

        const data = await fetcher(fetch).fetch({ ...inside });

        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe(FALLBACK);
        expect(data.elements).toHaveLength(1);
    });

    test("coverage が無効なら外部だけを使う", async () => {
        env.OVERPASS_ENDPOINT = FALLBACK;
        env.OSM_SELF_HOSTED_ENDPOINT = SELF;
        env.OSM_SELF_HOSTED_COVERAGE = "壊れた値";
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { fetch, calls } = fakeFetch((c) => ok([midNode(1, c.boundaries)]));

        await fetcher(fetch).fetch({ ...inside });

        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe(FALLBACK);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe("セル単位の振り分け", () => {
    beforeEach(() => {
        env.OVERPASS_ENDPOINT = FALLBACK;
        env.OSM_SELF_HOSTED_ENDPOINT = SELF;
        env.OSM_SELF_HOSTED_COVERAGE = JAPAN;
    });

    test("カバレッジ内は自前へ送る", async () => {
        const { fetch, calls } = fakeFetch((c) => ok([midNode(1, c.boundaries)]));

        const data = await fetcher(fetch).fetch({ ...inside });

        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual({ endpoint: SELF, boundaries: [inside] });
        expect(data.elements).toEqual([midNode(1, [inside])]);
    });

    test("カバレッジ外は外部へ送る", async () => {
        const { fetch, calls } = fakeFetch((c) => ok([midNode(2, c.boundaries)]));

        const data = await fetcher(fetch).fetch({ ...outside });

        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe(FALLBACK);
        expect(calls[0].boundaries.length).toBeGreaterThan(0);
        expect(data.elements).toEqual([midNode(2, calls[0].boundaries)]);
    });

    test("混在すれば自前と外部へ 1 回ずつ、結果を結合する", async () => {
        env.OSM_SELF_HOSTED_COVERAGE = `0,0,${D},1`;
        const { fetch, calls } = fakeFetch((c) => ok([midNode(c.endpoint === SELF ? 1 : 2, c.boundaries)]));

        const data = await fetcher(fetch).fetch({ minLat: 0, minLng: 0, maxLat: 2 * D, maxLng: D });

        const byEndpoint = new Map(calls.map((c) => [c.endpoint, c.boundaries]));
        expect(byEndpoint.get(SELF)).toEqual([a]);
        expect(byEndpoint.get(FALLBACK)).toEqual([b]);
        expect(calls).toHaveLength(2);
        expect(data.elements.map((e: { id: number }) => e.id).sort()).toEqual([1, 2]);
    });

    test("自前が throw しても外部へ再送しない", async () => {
        const { fetch, calls } = fakeFetch((c) => {
            if (c.endpoint === SELF) throw new Error("Overpass API エラー: 500");
            return ok([midNode(9, c.boundaries)]);
        });

        await expect(fetcher(fetch).fetch({ ...inside })).rejects.toThrow("500");
        expect(calls.map((c) => c.endpoint)).toEqual([SELF]);
    });
});
