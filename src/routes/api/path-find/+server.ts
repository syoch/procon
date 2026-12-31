import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { doPathFind } from './pathFind';
import { getOsmDataFetcher, OSMCellLimitError } from '$lib/osm';
import { RequestContext } from '$lib/tracing/requestContext';
import type z from 'zod';
import { pathFindReqSchema } from './query';
import type { GsiTile } from '$lib/gsi';
import type { PlateauMeshData } from '$lib/plateau/parse';
import type { GsiRoadSegment } from '$lib/gsi/parse';
import { getGsiFsCache, getGsiTableCache } from '$lib/gsi/cache';
import { fetchGsiRoadTile } from '$lib/gsi/gsi-fetcher';
import { fetchPlateauMesh } from '$lib/plateau/plateau-fetcher';
import { getPlateauFsCache, getPlateauTableCache } from '$lib/plateau/cache';
import { cachedFetcher, type DataFetcher } from '$lib/utils/cache';

let gsiFetcher: DataFetcher<GsiTile, GsiRoadSegment[]> | undefined;
let plateauFetcher: DataFetcher<string, PlateauMeshData> | undefined;

/** GSI の取得 fetcher。キャッシュは解決済みのものを組み合わせる */
function getGsiFetcher(): DataFetcher<GsiTile, GsiRoadSegment[]> {
    gsiFetcher ??= cachedFetcher([getGsiTableCache(), getGsiFsCache()], fetchGsiRoadTile);
    return gsiFetcher;
}

/** PLATEAU の取得 fetcher。キャッシュは解決済みのものを組み合わせる */
function getPlateauFetcher(): DataFetcher<string, PlateauMeshData> {
    plateauFetcher ??= cachedFetcher([getPlateauTableCache(), getPlateauFsCache()], fetchPlateauMesh);
    return plateauFetcher;
}


/** トレースに残すフィールドを明示する。スキーマに機微な値が増えても保存しない。 */
function describeRequest(req: z.infer<typeof pathFindReqSchema>): string {
    return [
        `begin=${JSON.stringify(req.begin)}`,
        `end=${JSON.stringify(req.end)}`,
        `parameters=${JSON.stringify(req.parameters)}`,
        `highways=${[...req.profile.highways].join(",")}`,
    ].join(" ");
}

export const POST: RequestHandler = async ({ request }) => {
    const requestedAt = new Date();
    const perfCtx = new RequestContext(requestedAt, "POST", request.url);
    const osmFetcher = getOsmDataFetcher();
    const gsiFetcher = getGsiFetcher();
    const plateauFetcher = getPlateauFetcher();
    try {
        const body = await request.json();
        const query = pathFindReqSchema.safeParse(body);
        if (!query.success) {
            return json({ error: 'Invalid request body', details: query.error.issues }, { status: 400 });
        }
        const req = query.data;
        perfCtx.log(`request: ${describeRequest(req)}`);

        const res = await doPathFind(perfCtx, req, osmFetcher, gsiFetcher, plateauFetcher);

        return json(res)
    } catch (error) {
        perfCtx.logError(error);
        // 範囲が広すぎるのは利用者の入力で直せる。500 ではなく 422 で理由を返す
        if (error instanceof OSMCellLimitError) {
            return json({
                found: false,
                reason: "NO_ROUTE",
                message: `経路が長すぎます。始点と終点を近づけてください (取得対象セル ${error.cells} 枚 > 上限 ${error.limit} 枚)`,
            }, { status: 422 });
        }
        throw error;
    } finally {
        perfCtx.endMeasurement();
    }
};
