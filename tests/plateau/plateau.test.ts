import { describe, expect, test, vi } from "vitest";
import {
  buildMeshData, coordinateToMesh, meshBoundary, meshesAlongPath, requirePlateauMeshes, requirePlateauObstacles,
  sliceAtHeight, UNKNOWN_BUILDING_HEIGHT_M, VIEW_HEIGHT_M, type PlateauCacheManager,
} from "../../src/lib/plateau";
import { parseCityGmlBuildings, selectBuildingFileUrls, STOREY_HEIGHT_M, type PlateauMeshData } from "../../src/lib/plateau/parse";
import { cachedFetcher, TableCache, type DataFetcher } from "$lib/utils/cache";

/** 緯度 経度 高さ の並びで正方形の posList を作る */
const square = (lat: number, lng: number, size: number, z: number) =>
  [[lat, lng], [lat, lng + size], [lat + size, lng + size], [lat + size, lng], [lat, lng]]
    .map(([a, b]) => `${a} ${b} ${z}`).join(" ");

const polygon = (posList: string) =>
  `<gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>${posList}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>`;

const lod0Building = (lat: number, lng: number, height: string) => `
  <core:cityObjectMember><bldg:Building gml:id="b">
    <bldg:measuredHeight uom="m">${height}</bldg:measuredHeight>
    <bldg:lod0RoofEdge><gml:MultiSurface><gml:surfaceMember>${polygon(square(lat, lng, 0.0001, 0))}</gml:surfaceMember></gml:MultiSurface></bldg:lod0RoofEdge>
  </bldg:Building></core:cityObjectMember>`;

describe("coordinateToMesh / meshBoundary", () => {
  test("東京駅は 3 次メッシュ 53394611", () => {
    expect(coordinateToMesh(35.681236, 139.767125)).toBe("53394611");
  });
  test("メッシュの範囲は元の点を含み、大きさは緯度 30 秒 × 経度 45 秒", () => {
    const b = meshBoundary(coordinateToMesh(37.4474, 138.8513));
    expect(b.minLat).toBeLessThanOrEqual(37.4474);
    expect(b.maxLat).toBeGreaterThan(37.4474);
    expect(b.minLng).toBeLessThanOrEqual(138.8513);
    expect(b.maxLng).toBeGreaterThan(138.8513);
    expect(b.maxLat - b.minLat).toBeCloseTo(1 / 120, 9);
    expect(b.maxLng - b.minLng).toBeCloseTo(1 / 80, 9);
  });
});

describe("meshesAlongPath", () => {
  test("経路の途中のメッシュも取りこぼさない", () => {
    const meshes = meshesAlongPath([{ lat: 37.45, lng: 138.8 }, { lat: 37.45, lng: 138.85 }]);
    expect(meshes).toContain(coordinateToMesh(37.45, 138.825));
    // 0.05° / 0.0125° で 4〜5 枚
    expect(meshes.length).toBeGreaterThanOrEqual(4);
    expect(meshes.length).toBeLessThanOrEqual(5);
  });
  test("bufferMeshes = 1 なら 1 点の周りの 3×3 枚", () => {
    expect(meshesAlongPath([{ lat: 37.45, lng: 138.85 }], 1)).toHaveLength(9);
  });
});

describe("selectBuildingFileUrls", () => {
  test("同じ市区町村は新しい整備年度だけを使い、関係するメッシュのファイルだけを選ぶ", () => {
    const urls = selectBuildingFileUrls({
      cities: [
        { cityCode: "15202", year: 2022, files: { bldg: [{ code: "56381638", url: "old" }] } },
        { cityCode: "15202", year: 2023, files: { bldg: [{ code: "56381638", url: "new" }, { code: "56381639", url: "other" }] } },
        { cityCode: "15211", year: 2023, files: { bldg: [{ code: "56381638", url: "neighbor-city" }] } },
      ],
    }, "56381638");
    expect(urls.sort()).toEqual(["neighbor-city", "new"]);
  });
  test("形の違う応答は空", () => {
    expect(selectBuildingFileUrls(null, "56381638")).toEqual([]);
    expect(selectBuildingFileUrls({ error: "x" }, "56381638")).toEqual([]);
  });
});

describe("parseCityGmlBuildings", () => {
  test("lod0 の足元と measuredHeight を読む (posList は緯度 経度 の順)", () => {
    const [b] = parseCityGmlBuildings(lod0Building(37.45, 138.85, "12.5"));
    expect(b.height).toBe(12.5);
    expect(b.ring.slice(0, 2)).toEqual([138.85, 37.45]);
    expect(b.ring).toHaveLength(10);
  });

  test("lod1Solid だけの建物は、底面を足元に、高さの幅を高さにする", () => {
    const gml = `<bldg:Building gml:id="b"><bldg:lod1Solid><gml:Solid><gml:exterior><gml:CompositeSurface>
      <gml:surfaceMember>${polygon(square(37.45, 138.85, 0.0001, 28))}</gml:surfaceMember>
      <gml:surfaceMember>${polygon(square(37.4501, 138.8501, 0.00005, 20))}</gml:surfaceMember>
    </gml:CompositeSurface></gml:exterior></gml:Solid></bldg:lod1Solid></bldg:Building>`;
    const [b] = parseCityGmlBuildings(gml);
    expect(b.height).toBeCloseTo(8);
    expect(b.ring.slice(0, 2)).toEqual([138.8501, 37.4501]);
  });

  test("不明な高さ (-9999) は地上階数から推定し、それも無ければ null", () => {
    const withStoreys = lod0Building(37.45, 138.85, "-9999").replace("</bldg:Building>", "<bldg:storeysAboveGround>2</bldg:storeysAboveGround></bldg:Building>");
    expect(parseCityGmlBuildings(withStoreys)[0].height).toBe(2 * STOREY_HEIGHT_M);
    expect(parseCityGmlBuildings(lod0Building(37.45, 138.85, "-9999"))[0].height).toBeNull();
  });

  test("BuildingPart は部分ごとに 1 件とし、高さが無い部分は建物全体の高さを使う", () => {
    const part = (lat: number, height?: number) => `<bldg:BuildingPart gml:id="p">
      ${height === undefined ? "" : `<bldg:measuredHeight uom="m">${height}</bldg:measuredHeight>`}
      <bldg:lod0RoofEdge><gml:MultiSurface><gml:surfaceMember>${polygon(square(lat, 138.85, 0.0001, 0))}</gml:surfaceMember></gml:MultiSurface></bldg:lod0RoofEdge>
    </bldg:BuildingPart>`;
    const gml = `<bldg:Building gml:id="b"><bldg:measuredHeight uom="m">30</bldg:measuredHeight>
      <bldg:consistsOfBuildingPart>${part(37.45, 10)}</bldg:consistsOfBuildingPart>
      <bldg:consistsOfBuildingPart>${part(37.451)}</bldg:consistsOfBuildingPart>
    </bldg:Building>`;
    expect(parseCityGmlBuildings(gml).map((b) => b.height)).toEqual([10, 30]);
  });

  test("足元の形が無い建物は使わない", () => {
    expect(parseCityGmlBuildings(`<bldg:Building gml:id="b"><bldg:measuredHeight uom="m">5</bldg:measuredHeight></bldg:Building>`)).toEqual([]);
  });
});

describe("buildMeshData / sliceAtHeight", () => {
  const mesh = coordinateToMesh(37.4474, 138.8513);
  const b = meshBoundary(mesh);

  test("整備範囲外 (null) は covered = false", () => {
    expect(buildMeshData(mesh, null)).toEqual({ covered: false, buildings: [] });
  });

  test("メッシュの外にある建物は含めない (粗いメッシュのファイルで重複させない)", () => {
    const data = buildMeshData(mesh, [lod0Building(b.minLat + 0.001, b.minLng + 0.001, "5") + lod0Building(b.maxLat + 0.001, b.minLng + 0.001, "5")]);
    expect(data.covered).toBe(true);
    expect(data.buildings).toHaveLength(1);
  });

  test("指定の高さより高い建物だけを障害物にする (高さ不明は UNKNOWN_BUILDING_HEIGHT_M とみなす)", () => {
    const data: PlateauMeshData = {
      covered: true,
      buildings: [
        { height: 1.0, ring: [0, 0, 1, 0, 1, 1] },
        { height: 2.0, ring: [0, 0, 1, 0, 1, 1] },
        { height: null, ring: [0, 0, 1, 0, 1, 1] },
      ],
    };
    const low = sliceAtHeight([{ mesh, data }], VIEW_HEIGHT_M);
    expect(low.heightM).toBe(VIEW_HEIGHT_M);
    expect(low.obstacles.map((o) => o.height)).toEqual([2.0, UNKNOWN_BUILDING_HEIGHT_M]);
    expect(low.coveredMeshes.has(mesh)).toBe(true);

    const high = sliceAtHeight([{ mesh, data }], 2.5);
    expect(high.obstacles.map((o) => o.height)).toEqual([UNKNOWN_BUILDING_HEIGHT_M]);
  });

  test("整備範囲外のメッシュは coveredMeshes に入れない", () => {
    expect(sliceAtHeight([{ mesh, data: { covered: false, buildings: [] } }]).coveredMeshes.size).toBe(0);
  });
});

describe("requirePlateauMeshes", () => {
  const memoryCache = () => new TableCache<string, PlateauMeshData>(10, (mesh) => mesh);
  const mesh = coordinateToMesh(37.4474, 138.8513);
  const mesh_bound = meshBoundary(mesh);

  test("未キャッシュのメッシュだけを取得し、整備範囲外も保存する", async () => {
    const manager = memoryCache();
    const buildings = [lod0Building(mesh_bound.minLat + 0.001, mesh_bound.minLng + 0.001, "5")];
    const fetchMesh = {
      fetch: vi.fn(async function (m: string) {
        return buildMeshData(m, m === mesh ? buildings : null);
      }),
      instantFetch: async (m: string) => null,
    } satisfies DataFetcher<string, PlateauMeshData>;
    const fetcher = cachedFetcher([manager], fetchMesh);

    const other = coordinateToMesh(37.5, 138.9);

    await requirePlateauMeshes([mesh, other], fetcher);

    expect((await manager.read(mesh))?.buildings).toHaveLength(1);
    expect((await manager.read(other))).toEqual({ covered: false, buildings: [] });

    fetchMesh.fetch.mockClear();
    const again = await requirePlateauMeshes([mesh, other], fetcher);
    expect(fetchMesh.fetch).not.toHaveBeenCalled();
    expect(again).toHaveLength(2);
  });

  test("取得に失敗したメッシュは結果にもキャッシュにも入れない", async () => {
    const manager = memoryCache();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    const fetcher = async () => { throw new Error("network"); };
    const res = await requirePlateauMeshes([mesh], cachedFetcher([manager], { fetch: fetcher, instantFetch: async () => null }));
    expect(res).toEqual([]);
    expect(await manager.read(mesh)).toBeNull();
    warn.mockRestore();
  });

  test("上限を超えるメッシュ数なら何も取得しない", async () => {
    const manager = memoryCache();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    const fetchMesh = {
      fetch: vi.fn(async () => {
        throw new Error("should not be called");
      }), instantFetch: async () => {
        throw new Error("should not be called");
      }
    } satisfies DataFetcher<string, PlateauMeshData>;

    const res = await requirePlateauMeshes(
      ["1", "2", "3"],
      cachedFetcher([manager], fetchMesh),
      { maxMeshes: 2 }
    );

    expect(res).toEqual([]);
    expect(fetchMesh.fetch).not.toHaveBeenCalled();

    warn.mockRestore();
  });

  test("時間の上限を過ぎたら新しくは取得しない (キャッシュ済みは使う)", async () => {
    const manager = memoryCache();
    manager.save(mesh, { covered: true, buildings: [] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    const fetchMesh = {
      fetch: vi.fn(async () => {
        throw new Error("should not be called");
      }), instantFetch: async () => {
        throw new Error("should not be called");
      }
    } satisfies DataFetcher<string, PlateauMeshData>;
    const res = await requirePlateauMeshes(
      [mesh, "other"],
      cachedFetcher([manager], fetchMesh),
      { budgetMs: 0 }
    );
    expect(res.map((r) => r.mesh)).toEqual([mesh]);
    expect(fetchMesh.fetch).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("requirePlateauObstacles は heightM の高さで切り出す", async () => {
    const manager = memoryCache();
    const gml = [
      lod0Building(mesh_bound.minLat + 0.001, mesh_bound.minLng + 0.001, "1.0"),
      lod0Building(mesh_bound.minLat + 0.002, mesh_bound.minLng + 0.001, "10")
    ].join("");
    const map = await requirePlateauObstacles(
      [mesh],
      cachedFetcher([manager], {
        fetch: async () => buildMeshData(mesh, [gml]),
        instantFetch: async () => null
      }),
      { heightM: 1.5 }
    );
    expect(map.heightM).toBe(1.5);
    expect(map.obstacles.map((o) => o.height)).toEqual([10]);
  });
});