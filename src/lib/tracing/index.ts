import z from "zod";

export interface RecordingBackend {
    finishRequest(requestId: string, performance: PerfMeasurement): void;
    insertLogLine(requestId: string, log: string): void;
    insertRequest(requestedAt: Date, method: string, url: string, start: number): string | undefined;
}

export const perfMeasurementSchema = z.strictObject({
    entries: z.array(z.strictObject({
        name: z.string(),
        startTime: z.number(),
        endTime: z.number(),
        userDuration: z.number().optional(),
        systemDuration: z.number().optional()
    })),
    start: z.number(),
    end: z.number()
});

export type PerfMeasurement = z.infer<typeof perfMeasurementSchema>
export function isPerfMeasurement(perf: any): perf is PerfMeasurement {
    return perfMeasurementSchema.safeParse(perf).success;
}



export const rawBootRecordSchema = z.strictObject({
    id: z.string(),
    headHash: z.string(),
    bootedAt: z.number()
});

export type RawBootRecord = z.infer<typeof rawBootRecordSchema>;
export function isRawBootRecord(info: any): info is RawBootRecord {
    return rawBootRecordSchema.safeParse(info).success;
}



export type BootRecord = {
    id: string,
    headHash: string,
    bootedAt: Date
};



export const logLineSchema = z.strictObject({
    loggedAt: z.number(),
    log: z.string()
});

export type LogLine = z.infer<typeof logLineSchema>;
export function isLogLine(info: any): info is LogLine {
    return logLineSchema.safeParse(info).success;
}



export const rawRequestRecordSchema = z.strictObject({
    id: z.string(),
    requestedAt: z.number(),
    bootId: z.string(),
    method: z.string(),
    url: z.string(),
    perf: perfMeasurementSchema,
    logs: z.array(logLineSchema)
});
export type RawRequestRecord = z.infer<typeof rawRequestRecordSchema>;
export function isRawRequestRecord(info: any): info is RawRequestRecord {
    return rawRequestRecordSchema.safeParse(info).success;
}



export type RequestRecord = {
    id: string
    requestedAt: Date
    bootId: string
    method: string
    url: string
    perf: PerfMeasurement
    logs: LogLine[]
};
