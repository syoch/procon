import { describe, expect, test, vi } from "vitest";

import { parseCoverage } from "../../src/lib/osm/endpoint-routing";

describe("parseCoverage", () => {
    test("正しい値", () => {
        expect(parseCoverage("23.984375,122.875,45.625,154.015625")).toEqual({
            minLat: 23.984375,
            maxLat: 45.625,
            minLng: 122.875,
            maxLng: 154.015625,
        });
    });

    test("空白を許す", () => {
        expect(parseCoverage(" 1 , 2 , 3 , 4 ")).toEqual({
            minLat: 1,
            maxLat: 3,
            minLng: 2,
            maxLng: 4,
        });
    });

    test("未設定・空文字は null", () => {
        expect(parseCoverage(undefined)).toBeNull();
        expect(parseCoverage("")).toBeNull();
        expect(parseCoverage("   ")).toBeNull();
    });

    test("要素数が違えば null (警告)", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        expect(parseCoverage("1,2,3")).toBeNull();
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    test("数値でなければ null (警告)", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        expect(parseCoverage("a,b,c,d")).toBeNull();
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    test("上下・左右が逆なら null (警告)", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        expect(parseCoverage("40,130,30,140")).toBeNull();
        expect(parseCoverage("30,140,40,130")).toBeNull();
        expect(warn).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });
});