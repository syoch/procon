import { boundaryCovers, type Boundary } from "./boundary";
import { env } from "$env/dynamic/private";

type SelfHostedConfig = { endpoint: string; coverage: Boundary };

/** `selfHostedConfig` の結果。同じ設定の間は再計算しない */
let selfHostedCache: { key: string; value: SelfHostedConfig | null } | null = null;

/**
 * 自前 Overpass の設定を env から読む。
 *
 * `OSM_SELF_HOSTED_ENDPOINT` が未設定なら null（現行の挙動）。
 * endpoint はあるが `OSM_SELF_HOSTED_COVERAGE` が無効なら null を返し、警告する。
 * 誤ってカバレッジ外を自前へ送らないため、無効値を日本全体などに倒さない。
 *
 * 設定値の組み合わせごとに 1 度だけ計算する。
 * 毎リクエスト計算すると、無効な値の警告が取得のたびに出る。
 */
export function selfHostedConfig(): SelfHostedConfig | null {
    const endpoint = env.OSM_SELF_HOSTED_ENDPOINT;
    const rawCoverage = env.OSM_SELF_HOSTED_COVERAGE;
    const key = `${endpoint ?? ""}\u0000${rawCoverage ?? ""}`;
    if (selfHostedCache !== null && selfHostedCache.key === key) {
        return selfHostedCache.value;
    }

    let value: SelfHostedConfig | null = null;
    if (endpoint) {
        const coverage = parseCoverage(rawCoverage);
        if (coverage === null) {
            console.warn(
                "OSM_SELF_HOSTED_ENDPOINT は設定されていますが OSM_SELF_HOSTED_COVERAGE が無効なため、外部ミラーだけを使います",
            );
        } else {
            value = { endpoint, coverage };
        }
    }
    selfHostedCache = { key, value };
    return value;
}

/**
 * その boundary を自前 Overpass が担当するか。担当するのは「完全に内」だけ。
 *
 * 経路の判定に使う。
 * 自前の結果も外部と同じキャッシュに保存する。
 * 跨ぐものは外部が担当するので false（外部の結果としてキャッシュしてよい）。
 */
export function isSelfHostedBoundary(bound: Boundary): boolean {
    const config = selfHostedConfig();
    return config !== null && boundaryCovers(config.coverage, bound);
}

/**
 * `OSM_SELF_HOSTED_COVERAGE` の値を読む。
 *
 * 形式は `minLat,minLng,maxLat,maxLng` のカンマ区切り。
 * 未設定・空文字・解釈できない値は null を返し、警告する。
 * 誤った値を「日本全体」などに倒さない。倒すとカバレッジ外のセルを
 * 自前へ送って空キャッシュを作る。
 */
export function parseCoverage(raw: string | undefined): Boundary | null {
    if (raw === undefined || raw.trim() === "") {
        return null;
    }
    const parts = raw.split(",").map((p) => Number(p.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
        console.warn(
            `OSM_SELF_HOSTED_COVERAGE="${raw}" を解釈できないため、自前 Overpass を使いません`,
        );
        return null;
    }
    const [minLat, minLng, maxLat, maxLng] = parts;
    if (minLat >= maxLat || minLng >= maxLng) {
        console.warn(
            `OSM_SELF_HOSTED_COVERAGE="${raw}" の上下・左右が逆です。自前 Overpass を使いません`,
        );
        return null;
    }
    return { minLat, maxLat, minLng, maxLng };
}