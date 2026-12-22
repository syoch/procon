import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { doPathFind } from './pathFind';
import { OSMCellLimitError } from '$lib/osm';
import { RequestContext } from '$lib/tracing/requestContext';
import type z from 'zod';
import { pathFindReqSchema } from './query';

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
    try {
        const body = await request.json();
        const query = pathFindReqSchema.safeParse(body);
        if (!query.success) {
            return json({ error: 'Invalid request body', details: query.error.issues }, { status: 400 });
        }
        const req = query.data;
        perfCtx.log(`request: ${describeRequest(req)}`);

        const res = await doPathFind(perfCtx, req);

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
