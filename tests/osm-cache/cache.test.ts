import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, writeFile, utimes } from "fs/promises";
import { basename, join } from "path";
import { tmpdir } from "os";
import type { Boundary } from "../../src/lib/osm/boundary";
import { divideBoundary } from "../../src/lib/osm/boundary";
import { OSM_CACHE_VERSION } from "../../src/lib/osm/cache";

/** OSM_CACHE_DIR を一時ディレクトリに向けてからキャッシュマネージャを読み込む */
let cacheDir: string;
let mod: typeof import("../../src/lib/osm/cache");

vi.mock("$env/dynamic/private", () => ({
  env: {
    get OSM_CACHE_DIR() {
      return process.env.TEST_OSM_CACHE_DIR;
    },
  },
}));

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "osm-cache-test-"));
  process.env.TEST_OSM_CACHE_DIR = cacheDir;
  vi.resetModules();
  mod = await import("../../src/lib/osm/cache");
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
  delete process.env.TEST_OSM_CACHE_DIR;
});

/** 1/64 度格子のセル */
const UUID_A = "00000000-0000-0000-0000-000000000000";
const UUID_B = "11111111-1111-1111-1111-111111111111";
const TEMP_RE = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i;

const D = 1 / 64;
function cell(latIndex: number, lngIndex: number): Boundary {
  return {
    minLat: 37 + latIndex * D,
    minLng: 138 + lngIndex * D,
    maxLat: 37 + (latIndex + 1) * D,
    maxLng: 138 + (lngIndex + 1) * D,
  };
}

const SAMPLE: App.OSMData = {
  elements: [
    { type: "node", id: 1, lat: 37.001, lon: 138.001 },
    { type: "way", id: 10, nodes: [1], tags: { highway: "residential" } },
  ],
};


test("save 後にキャッシュファイルが読み出せる", async () => {
  await mod.getOsmFsCache().save(cell(0, 0), SAMPLE);
  const read = await mod.getOsmFsCache().read(cell(0, 0));
  expect(read).toEqual(SAMPLE);
});

test("save は書き込み後に一時ファイルを残さない", async () => {
  await mod.getOsmFsCache().save(cell(0, 0), SAMPLE);
  const files = await readdir(cacheDir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/\.json$/);
  expect(files.some((f) => TEMP_RE.test(f))).toBe(false);
});

test("save は空データも保存する (その領域に道が無いのは正当な状態)", async () => {
  await mod.getOsmFsCache().save(cell(0, 0), { elements: [] });
  const files = await readdir(cacheDir);
  expect(files).toHaveLength(1);
  // ヒットになるので、このセルは検索のたびに Overpass を問い合わせない
  expect(await mod.getOsmFsCache().read(cell(0, 0))).toEqual({ elements: [] });
});

test("save はキャッシュディレクトリが無ければ作る", async () => {
  const nested = join(cacheDir, "deep", "path");
  process.env.TEST_OSM_CACHE_DIR = nested;
  vi.resetModules();
  const m = await import("../../src/lib/osm/cache");
  await m.getOsmFsCache().save(cell(0, 0), SAMPLE);
  expect(await m.getOsmFsCache().read(cell(0, 0))).toEqual(SAMPLE);
});


test("read は空データもキャッシュヒットとして返す", async () => {
  // 空をヒットにしないと、道路のない領域は検索のたびに Overpass を問い合わせることになる
  const bound = cell(0, 0);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  await writeFile(join(cacheDir, name), JSON.stringify({ elements: [] }), "utf-8");

  expect(await mod.getOsmFsCache().read(bound)).toEqual({ elements: [] });
});

test("保存するファイル名には形式の版が付く", async () => {
  const bound = cell(0, 0);
  await mod.getOsmFsCache().save(bound, SAMPLE);
  expect(await readdir(cacheDir)).toEqual([
    `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`,
  ]);
});

test("版の無い古い形式のファイルと、版が違うファイルは読まない (取り直す)", async () => {
  // 古い形式のキャッシュにはノードのタグ (信号・一時停止) が無いので、読むと信号が無いことになってしまう
  const bound = cell(0, 0);
  const coords = `${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}`;
  await writeFile(join(cacheDir, `${coords}.json`), JSON.stringify(SAMPLE), "utf-8");
  await writeFile(join(cacheDir, `v${OSM_CACHE_VERSION - 1}-${coords}.json`), JSON.stringify(SAMPLE), "utf-8");
  await writeFile(join(cacheDir, `v${OSM_CACHE_VERSION + 1}-${coords}.json`), JSON.stringify(SAMPLE), "utf-8");

  expect(await mod.getOsmFsCache().read(bound)).toBeNull();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await mod.getOsmFsCache().listCaches()).toEqual([]);
  warn.mockRestore();
});

test("版の付いた名前は、南緯・西経 (負の座標) でも読み書きできる", async () => {
  const bound = { minLat: -35.5, minLng: -58.5, maxLat: -35.484375, maxLng: -58.484375 };
  await mod.getOsmFsCache().save(bound, SAMPLE);
  expect(await mod.getOsmFsCache().read(bound)).toEqual(SAMPLE);
  const cells = await mod.getOsmFsCache().listCaches();
  expect(cells.map((c) => c.query)).toEqual([bound]);
});

// 並行 saveCache の rename は EPERM を返すことがあるが、
// 有界リトライ (#128) で回復するので全環境で実行する
test("save を並行実行しても一時ファイルが残らない (atomic)", async () => {
  const bounds = Array.from({ length: 20 }, (_, k) => cell(k, 0));
  await Promise.all(bounds.flatMap((b) => [
    mod.getOsmFsCache().save(b, SAMPLE),
    mod.getOsmFsCache().save(b, SAMPLE)
  ]));

  const files = await readdir(cacheDir);
  expect(files.filter((f) => TEMP_RE.test(f))).toHaveLength(0);
  expect(files).toHaveLength(bounds.length);
  for (const b of bounds) {
    expect(await mod.getOsmFsCache().read(b)).toEqual(SAMPLE);
  }
});

// Windows では chmod による書き込み禁止が効かず saveCache が成功する。
// root と同じく、その環境では失敗を作れないので除外する。
test.runIf(process.getuid?.() !== 0 && process.platform !== "win32")(
  "書き込みに失敗しても一時ファイルを残さない",
  async () => {
    // ディレクトリは存在するが書き込めない状態にすることで、
    // writeFile が失敗する状況を作る (mkdir は成功している必要がある)
    const readOnly = join(cacheDir, "ro");
    await mkdir(readOnly, { recursive: true });
    await chmod(readOnly, 0o500);
    process.env.TEST_OSM_CACHE_DIR = readOnly;
    vi.resetModules();
    const m = await import("../../src/lib/osm/cache");

    await expect(m.getOsmFsCache().save(cell(0, 0), SAMPLE)).rejects.toThrow();

    const files = await readdir(readOnly);
    expect(files.filter((f) => TEMP_RE.test(f))).toHaveLength(0);
    await chmod(readOnly, 0o700);
  },
);

test("read は未キャッシュなら null", async () => {
  expect(await mod.getOsmFsCache().read(cell(3, 3))).toBeNull();
});

test("read は壊れた JSON を例外にせず miss として扱う (自己修復)", async () => {
  const bound = cell(0, 0);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  await writeFile(join(cacheDir, name), "{ 壊れた JSON", "utf-8");

  expect(await mod.getOsmFsCache().read(bound)).toBeNull();
});


test("listCaches: 正座標・負座標とも正しく復元する", async () => {
  const nagaoka = cell(0, 0);
  const newYork: Boundary = {
    minLat: 40.6,
    minLng: -73.9,
    maxLat: 40.7,
    maxLng: -73.8,
  };
  await mod.getOsmFsCache().save(nagaoka, SAMPLE);
  await mod.getOsmFsCache().save(newYork, SAMPLE);


  const cells = await mod.getOsmFsCache().listCaches();
  const keys = cells.map((c) => JSON.stringify(c.query)).sort();
  expect(keys).toContain(JSON.stringify(nagaoka));
  expect(keys).toContain(JSON.stringify(newYork));
  expect(cells).toHaveLength(2);
});

test("listCaches: 一時ファイルと未知のファイルは除外する", async () => {
  const bound = cell(0, 0);
  await mod.getOsmFsCache().save(bound, SAMPLE);
  const base = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}`;
  // 書き込み途中で残った一時ファイルと、未知の形式のファイル
  await writeFile(join(cacheDir, `${base}.${UUID_B}.json`), "{}", "utf-8");
  await writeFile(join(cacheDir, "not-a-cache-file.txt"), "x", "utf-8");
  await writeFile(join(cacheDir, "1-2-3.json"), "{}", "utf-8");

  const cells = await mod.getOsmFsCache().listCaches();
  expect(cells).toHaveLength(1);
  expect(cells[0].query).toEqual(bound);
});

test("listCaches: mtime を返す", async () => {
  const bound = cell(0, 0);
  await mod.getOsmFsCache().save(bound, SAMPLE);

  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  const fixed = new Date("2020-01-02T03:04:05Z");
  await utimes(join(cacheDir, name), fixed, fixed);

  const cells = await mod.getOsmFsCache().listCaches();
  expect(cells).toHaveLength(1);
  expect(cells[0].fetchedAt).toBe(fixed.getTime());
});

test("listCaches: ディレクトリが無ければ空配列", async () => {
  const missing = join(cacheDir, "not-created-yet");
  process.env.TEST_OSM_CACHE_DIR = missing;
  vi.resetModules();
  const m = await import("../../src/lib/osm/cache");
  expect(await m.getOsmFsCache().listCaches()).toEqual([]);
});

test("listCaches: divideBoundary で作ったセルがそのまま復元できる", async () => {
  const cells = divideBoundary({
    minLat: 37,
    minLng: 138,
    maxLat: 37 + 3 * D,
    maxLng: 138 + 2 * D,
  });
  for (const b of cells) await mod.getOsmFsCache().save(b, SAMPLE);

  const listed = await mod.getOsmFsCache().listCaches();
  expect(listed).toHaveLength(cells.length);
  const listedKeys = new Set(listed.map((c) => JSON.stringify(c.query)));
  for (const b of cells) {
    expect(listedKeys.has(JSON.stringify(b))).toBe(true);
  }
});

test("保存した JSON の内容は osm-data の要素をそのまま保持する", async () => {
  const bound = cell(0, 0);
  await mod.getOsmFsCache().save(bound, SAMPLE);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  const raw = JSON.parse(await readFile(join(cacheDir, name), "utf-8"));
  expect(raw).toEqual(SAMPLE);
});

test("mkdir 済みでも save が失敗しない (existsSync 分岐)", async () => {
  await mkdir(cacheDir, { recursive: true });
  await mod.getOsmFsCache().save(cell(0, 0), SAMPLE);
  await mod.getOsmFsCache().save(cell(1, 1), SAMPLE);
  expect((await readdir(cacheDir)).length).toBe(2);
});


test("read は形が違うデータを例外にせず miss として扱う", async () => {
  const bound = cell(0, 0);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  const broken: unknown[] = [null, 123, "str", [], {}, { elements: null }, { elements: 123 }, { elements: {} }];

  for (const data of broken) {
    await writeFile(join(cacheDir, name), JSON.stringify(data), "utf-8");
    expect(await mod.getOsmFsCache().read(bound)).toBeNull();
  }
});

test("cleanupStaleTempFiles は古い一時ファイルを削除し、新しいものは残す", async () => {
  const base = `v${OSM_CACHE_VERSION}-${cell(0, 0).minLat}-${cell(0, 0).minLng}-${cell(0, 0).maxLat}-${cell(0, 0).maxLng}`;
  const oldTmp = join(cacheDir, `${base}.${UUID_A}.json`);
  const newTmp = join(cacheDir, `${base}.${UUID_B}.json`);
  const final = join(cacheDir, `${base}.json`);

  await writeFile(oldTmp, "{}", "utf-8");
  await writeFile(newTmp, "{}", "utf-8");
  await mod.getOsmFsCache().save(cell(0, 0), SAMPLE);

  const old = new Date(Date.now() - 7200_000);
  await utimes(oldTmp, old, old);

  const removed = await mod.getOsmFsCache().cleanupStaleTempFiles();
  expect(removed).toBe(1);

  const left = await readdir(cacheDir);
  expect(left).toContain(`${base}.${UUID_B}.json`); // 新しい方は残す
  expect(left).not.toContain(`${base}.${UUID_A}.json`); // 古い方は削除
  expect(left).toContain(basename(final)); // 本番ファイルは残る
  expect(await mod.getOsmFsCache().read(cell(0, 0))).toEqual(SAMPLE);
});

test("cleanupStaleTempFiles はディレクトリが無ければ 0", async () => {
  process.env.TEST_OSM_CACHE_DIR = join(cacheDir, "not-created");
  vi.resetModules();
  const m = await import("../../src/lib/osm/cache");
  expect(await m.getOsmFsCache().cleanupStaleTempFiles()).toBe(0);
});


test("read は要素の形が壊れたデータをヒットにしない (Overpass を呼ばず 500 になるのを防ぐ)", async () => {
  const bound = cell(0, 0);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
  const broken = [
    { elements: [{ type: "way", id: 1 }] },              // nodes が無い
    { elements: [{ type: "node", id: 1 }] },             // lat / lon が無い
    { elements: [null] },
    { elements: [{ type: "node", id: 1, lat: "x", lon: 1 }] },
  ];
  for (const data of broken) {
    await writeFile(join(cacheDir, name), JSON.stringify(data), "utf-8");
    expect(await mod.getOsmFsCache().read(bound)).toBeNull();
  }
  warn.mockRestore();
});

test("read は未知の要素種別を許容する (将来の Overpass 拡張に耐える)", async () => {
  const bound = cell(0, 0);
  const name = `v${OSM_CACHE_VERSION}-${bound.minLat}-${bound.minLng}-${bound.maxLat}-${bound.maxLng}.json`;
  await writeFile(
    join(cacheDir, name),
    JSON.stringify({ elements: [{ type: "relation", id: 1 }, { type: "node", id: 2, lat: 0.001, lon: 0.001 }] }),
    "utf-8",
  );
  expect(await mod.getOsmFsCache().read(bound)).not.toBeNull();
});

test("cleanupStaleTempFiles は save が一時ファイル名で作る形に限って削除する", async () => {
  const old = new Date(Date.now() - 7200_000);
  const realTmp = join(cacheDir, `v${OSM_CACHE_VERSION}-0-0-0.015625-0.015625.${UUID_A}.json`);
  const unrelated = join(cacheDir, "my-important-tmp.backup.json");
  await writeFile(realTmp, "{}", "utf-8");
  await writeFile(unrelated, "{}", "utf-8");
  await utimes(realTmp, old, old);
  await utimes(unrelated, old, old);

  const removed = await mod.getOsmFsCache().cleanupStaleTempFiles();
  expect(removed).toBe(1);

  const left = await readdir(cacheDir);
  expect(left).not.toContain(`v${OSM_CACHE_VERSION}-0-0-0.015625-0.015625.${UUID_A}.json`);
  expect(left).toContain("my-important-tmp.backup.json");
});

test("復元できないファイルは警告する (無音で無視しない)", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
  await writeFile(join(cacheDir, "not-a-cache-file.txt"), "x", "utf-8");
  const cells = await mod.getOsmFsCache().listCaches();
  expect(cells).toHaveLength(0);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

