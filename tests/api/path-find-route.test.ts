import { expect, test, vi } from "vitest";
import { OSMCellLimitError } from "../../src/lib/osm";

const { doPathFind } = vi.hoisted(() => ({ doPathFind: vi.fn() }));

vi.mock("../../src/routes/api/path-find/pathFind", () => ({ doPathFind }));
// +server.ts が fetcher を組み立てるときに参照する環境変数
vi.mock("$env/dynamic/private", () => ({
  env: { OVERPASS_ENDPOINT: "https://overpass.invalid/api" },
}));

import { POST } from "../../src/routes/api/path-find/+server";
import { MODE_IDS, MODE_PROFILES } from "../../src/lib/mode_profiles";
import { profileSchema } from "../../src/routes/api/path-find/query";

/** profileSchema に無い name / defaultParameters を除いてから parse する */
function parsedProfile() {
  const input = Object.fromEntries(
    Object.entries(MODE_PROFILES.car).filter(
      ([key]) => key !== "name" && key !== "defaultParameters",
    ),
  );
  return profileSchema.parse(input);
}

const parametersWith = (lambda: number) => ({
  lambda,
  mix_score_weight: 0.3,
  view_score_weight: 0.2,
  width_score_weight: 0.5,
});

/** POST ハンドラに渡す最小のリクエストを作る (overrides で項目を差し替える) */
function pathFindRequest(overrides: Record<string, unknown> = {}) {
  const request = {
    json: async () => ({
      begin: { lat: 37.44, lng: 138.85 },
      end: { lat: 37.45, lng: 138.87 },
      parameters: parametersWith(1),
      profile: parsedProfile(),
      ...overrides,
    }),
    url: "http://localhost/api/path-find",
  } as unknown as globalThis.Request;
  return POST({ request } as never);
}

test("セル上限超過は 422 と利用者向けメッセージを返す (#117)", async () => {
  doPathFind.mockRejectedValueOnce(new OSMCellLimitError(529, 512));

  const res = await pathFindRequest();

  expect(res.status).toBe(422);
  const body = await res.json();
  expect(body.found).toBe(false);
  expect(body.message).toContain("529");
  expect(body.message).toContain("512");
  expect(body.message).toContain("始点と終点を近づけてください");
});

test("lambda が負なら 400 を返し、経路探索を呼ばない (#92)", async () => {
  doPathFind.mockClear();

  const res = await pathFindRequest({ parameters: parametersWith(-1) });

  expect(res.status).toBe(400);
  expect(doPathFind).not.toHaveBeenCalled();
});

test("lambda が 0 なら受け付けて、そのまま経路探索に渡す (#92)", async () => {
  doPathFind.mockClear();
  doPathFind.mockResolvedValueOnce({ found: false, reason: "NO_ROUTE", message: "経路が見つかりませんでした。" });

  const res = await pathFindRequest({ parameters: parametersWith(0) });

  expect(res.status).toBe(200);
  expect(doPathFind.mock.calls[0][1].parameters).toMatchObject({ lambda: 0 });
});

/** JSON で届いた profile を Set に直して渡す */
for (const mode of MODE_IDS) {
  test(`JSON 化した profile を受け付ける: ${mode}`, async () => {
    doPathFind.mockClear();
    doPathFind.mockResolvedValueOnce({ found: false, reason: "NO_ROUTE", message: "経路が見つかりませんでした。" });

    const profile = MODE_PROFILES[mode];
    const jsonBody = JSON.parse(JSON.stringify({
      begin: { lat: 37.44, lng: 138.85 },
      end: { lat: 37.45, lng: 138.87 },
      parameters: parametersWith(1),
      profile: {
        ...Object.fromEntries(
          Object.entries(profile).filter(([key]) => key !== "name" && key !== "defaultParameters"),
        ),
        highways: [...profile.highways],
        pavedOnlyHighways: profile.pavedOnlyHighways ? [...profile.pavedOnlyHighways] : undefined,
        conditionalHighways: profile.conditionalHighways ? [...profile.conditionalHighways] : [],
      },
    }));
    const request = {
      json: async () => jsonBody,
      url: "http://localhost/api/path-find",
    } as unknown as globalThis.Request;

    const res = await POST({ request } as never);

    expect(res.status).toBe(200);
    expect(doPathFind.mock.calls[0][1].profile.highways).toBeInstanceOf(Set);
  });
}
