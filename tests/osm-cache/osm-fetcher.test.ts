import { expect, test, vi, beforeEach } from "vitest";
import type { Boundary } from "../../src/lib/osm/boundary";
import { OSMCellLimitError } from "../../src/lib/osm/limits";
import { osmFetcher } from "../../src/lib/osm/osm-fetcher";

// endpoint は引数で渡す。env は読まない
const ENDPOINT = "https://overpass.example.test/api";

const B: Boundary = { minLat: 37.44, minLng: 138.85, maxLat: 37.46, maxLng: 138.87 };

/** Overpass の応答を模した fetch。status と body を指定する */
function mockFetch(status: number, body: unknown) {
  const spy = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText: "Mocked",
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

test("与えられた endpoint へ投げて、正常な応答をそのまま返す", async () => {
  const data = { elements: [{ type: "node", id: 1, lat: 37.45, lon: 138.86 }] };
  const spy = mockFetch(200, data);

  expect(await osmFetcher(ENDPOINT, null).fetch([B])).toEqual(data);
  expect(spy.mock.calls[0][0]).toBe(ENDPOINT);
});

test("remark があれば失敗として扱う (要素が無くても)", async () => {
  const spy = mockFetch(200, {
    elements: [],
    remark: 'runtime error: Query timed out in "query" at line 2 after 4 seconds.',
  });

  await expect(osmFetcher(ENDPOINT, null).fetch([B])).rejects.toThrow(/Query timed out/);
  expect(spy).toHaveBeenCalledTimes(1);
});

test("remark があっても要素が入っていれば失敗として扱う", async () => {
  mockFetch(200, {
    elements: [{ type: "way", id: 1, nodes: [2], tags: { highway: "residential" } }],
    remark: 'runtime error: Query timed out in "print" at line 5 after 3 seconds.',
  });

  await expect(osmFetcher(ENDPOINT, null).fetch([B])).rejects.toThrow(/Query timed out/);
});

test("remark が空文字なら失敗として扱う", async () => {
  mockFetch(200, { elements: [], remark: "" });

  await expect(osmFetcher(ENDPOINT, null).fetch([B])).rejects.toThrow(/Overpass API エラー/);
});

test("remark が無ければ空要素も正常な応答として返す", async () => {
  const data = { elements: [] };
  mockFetch(200, data);

  expect(await osmFetcher(ENDPOINT, null).fetch([B])).toEqual(data);
});

test("HTTP エラーは失敗として扱う", async () => {
  mockFetch(504, "<html>gateway timeout</html>");

  await expect(osmFetcher(ENDPOINT, null).fetch([B])).rejects.toThrow(/504/);
});

test("0 セルなら取得せずに空の OSMData を返す", async () => {
  const spy = mockFetch(200, { elements: [] });

  expect(await osmFetcher(ENDPOINT, null).fetch([])).toEqual({ elements: [] });
  expect(spy).not.toHaveBeenCalled();
});

test("上限を超えるセルは取得前に throw する", async () => {
  const cells: Boundary[] = Array.from({ length: 3 }, (_, i) => ({
    minLat: i / 64, minLng: 0, maxLat: (i + 1) / 64, maxLng: 1 / 64,
  }));
  const spy = mockFetch(200, { elements: [] });

  await expect(osmFetcher(ENDPOINT, 2).fetch(cells)).rejects.toThrow(OSMCellLimitError);
  expect(spy).not.toHaveBeenCalled();
});

test("隣接するセルは 1 つの矩形にまとめて問い合わせる", async () => {
  const spy = mockFetch(200, { elements: [] });
  const cells: Boundary[] = [
    { minLat: 0, minLng: 0, maxLat: 1 / 64, maxLng: 1 / 64 },
    { minLat: 1 / 64, minLng: 0, maxLat: 2 / 64, maxLng: 1 / 64 },
  ];

  await osmFetcher(ENDPOINT, null).fetch(cells);

  const body = spy.mock.calls[0][1].body as string;
  expect(decodeURIComponent(body).match(/way["highway"]/g)).toHaveLength(1);
});
