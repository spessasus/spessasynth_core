// Assertion tests for the values of a custom curve, compared with a plain search over its points.
import { describe, expect, test } from "vitest";
import { CustomCurve, type CustomCurvePoint } from "../../../src";

// Binary search for the last point at or before x, then a straight line to the next one
function plainY(points: readonly CustomCurvePoint[], x: number) {
    if (x < points[0].x) return points[0].y;
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (points[mid].x <= x) low = mid;
        else high = mid - 1;
    }
    if (low === points.length - 1) return points[low].y;
    const a = points[low];
    const b = points[low + 1];
    return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
}

// Every raw value in all four combinations of polarity and direction, those with another value are listed
function wrongValues(curve: CustomCurve, points: readonly CustomCurvePoint[]) {
    const wrong = new Array<string>();
    for (const isBipolar of [false, true])
        for (const isNegative of [false, true])
            for (let raw = 0; raw <= 16_384; raw++) {
                const value = raw / 16_384;
                const x = (isNegative ? 1 - value : value) * 16_384;
                const y = plainY(points, x);
                const expected = Math.fround(
                    isBipolar ? (y - 8192) / 8192 : y / 16_384
                );
                const actual = curve.getValue(raw, isBipolar, isNegative);
                if (!Object.is(actual, expected))
                    wrong.push(
                        `${raw}${isBipolar ? " bipolar" : ""}${isNegative ? " negative" : ""}: ${actual} instead of ${expected}`
                    );
            }
    return wrong;
}

// Deterministic random numbers
let seed = 12_345;
const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
};

function randomPoints() {
    const count = 2 + Math.floor(random() * 40);
    const xs = new Array<number>();
    for (let i = 0; i < count; i++) {
        // Some points on the 7-bit grid, some off it, some repeated for vertical steps
        const r = random();
        let x = Math.floor(random() * 16_384);
        if (r < 0.3) x &= ~127;
        if (r > 0.85 && xs.length > 0) x = xs[xs.length - 1];
        xs.push(x);
    }
    xs.sort((a, b) => a - b);
    return xs.map((x) => ({ x, y: Math.floor(random() * 16_385) }));
}

const RAMP = [
    { x: 0, y: 0 },
    { x: 16_383, y: 16_384 }
];
const LATE_STEP = [
    { x: 3000, y: 9000 },
    { x: 3000, y: 100 },
    { x: 12_000, y: 16_000 }
];

describe("a curve has the value of a plain search at every raw value", () => {
    for (const [name, points] of [
        ["a ramp", RAMP],
        [
            "with a jump at the very end",
            [
                { x: 0, y: 0 },
                { x: 16_383, y: 8000 },
                { x: 16_384, y: 16_384 }
            ]
        ],
        ["with a step at its late start and an early end", LATE_STEP],
        [
            "with steps exactly on 7-bit values",
            [
                { x: 0, y: 0 },
                { x: 8192, y: 0 },
                { x: 8192, y: 16_384 },
                { x: 16_256, y: 16_384 },
                { x: 16_256, y: 4000 }
            ]
        ]
    ] as const)
        test(name, () => {
            expect(wrongValues(new CustomCurve(points), points)).toEqual([]);
        });

    test("200 random ones", () => {
        for (let i = 0; i < 200; i++) {
            const points = randomPoints();
            const wrong = wrongValues(new CustomCurve(points), points);
            expect(wrong, JSON.stringify(points)).toEqual([]);
        }
    });
});

test("setPoints replaces the values", () => {
    const curve = new CustomCurve(RAMP);
    curve.setPoints(LATE_STEP);
    expect(wrongValues(curve, LATE_STEP)).toEqual([]);
});
