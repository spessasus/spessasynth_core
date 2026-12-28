// Assertion tests for the custom curves in an SFe file (the CURV chunk, SFe 4.0, section 5.4).
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    IndexedByteArray,
    MIDIControllers,
    Modulator,
    ModulatorSource
} from "../../src";
import { readCurves } from "../../src/soundbank/soundfont/read/curves";
import {
    writeDword,
    writeWord
} from "../../src/utils/byte_functions/little_endian";
import { RIFFChunk } from "../../src/utils/riff_chunk";
import { readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { chunkData } from "../utils/sf2_file";

type Points = [number, number][];
const RAMP: Points = [
    [0, 0],
    [16_384, 16_384]
];

// A chunk with one curve that has no name. The count of the curves in front of it can be wrong
function curvData(points: Points, count = 1, bytesAfter = 0) {
    const data = new IndexedByteArray(4 + 42 + points.length * 4 + bytesAfter);
    writeDword(data, count);
    data.currentIndex += 40;
    writeWord(data, points.length);
    for (const value of points.flat()) writeWord(data, value);
    data.currentIndex = 0;
    return data;
}
const read = (data: IndexedByteArray) =>
    readCurves(new RIFFChunk("CURV", data.length, data));
const curveOf = (points: Points, name = "") =>
    new CustomCurve(
        points.map(([x, y]) => ({ x, y })),
        name
    );

test("a curve is read with its points, up to 16384", () => {
    expect(read(curvData(RAMP))).toMatchObject([
        { name: "", points: curveOf(RAMP).points }
    ]);
});

describe("a curve stays in the list as an invalid one with", () => {
    for (const [name, points] of [
        [
            "an x above 16384",
            [
                [0, 0],
                [16_385, 0]
            ]
        ],
        [
            "a y above 16384",
            [
                [0, 0],
                [16_384, 16_385]
            ]
        ],
        [
            "an x that goes back",
            [
                [100, 0],
                [99, 0]
            ]
        ],
        ["only one point", [[0, 0]]]
    ] satisfies [string, Points][])
        test(name, () => {
            expect(read(curvData(points))).toEqual([undefined]);
        });
});

describe("the whole chunk is invalid", () => {
    for (const [name, data, error] of [
        ["without a count", new IndexedByteArray(0), "too short"],
        [
            "when it is too short for the count",
            new IndexedByteArray(3),
            "too short"
        ],
        [
            "when it has fewer curves than the count",
            curvData(RAMP, 2),
            "truncated at curve 1"
        ],
        [
            "when it has less points than the curve",
            curvData(RAMP).slice(0, -4),
            "truncated at curve 0"
        ],
        [
            "when it has bytes after the last curve",
            curvData(RAMP, 1, 4),
            "4 bytes after its last curve"
        ]
    ] as const)
        test(name, () => {
            expect(() => read(data)).toThrow(error);
        });
});

describe("writing", () => {
    test("gives the same bytes", () => {
        const bank = makeBank(sineSample());
        bank.defaultModulators = [];
        bank.customCurves = [curveOf(RAMP)];
        const file = new Uint8Array(bank.writeSFe());
        expect(chunkData(file, "CURV")).toEqual(new Uint8Array(curvData(RAMP)));
    });

    // The count and the numbers of the curves have four bytes
    test("works with more than 65,536 curves", () => {
        const curves = Array.from({ length: 65_540 }, (_, i) =>
            curveOf(
                [
                    [0, i % 16_000],
                    [16_384, 16_384]
                ],
                `Curve ${i}`
            )
        );
        const bank = makeBank(sineSample(), {}, (zone, b) => {
            b.defaultModulators = [];
            b.customCurves = curves;
            zone.addModulators([
                new Modulator(
                    new ModulatorSource(
                        MIDIControllers.undefinedCC21,
                        curves[65_538],
                        true
                    ),
                    new ModulatorSource(),
                    GeneratorTypes.fineTune,
                    200
                )
            ]);
        });
        const copy = readBackSFe(bank);
        const [modulator] = copy.instruments[0].zones[0].modulators;
        expect(copy.customCurves).toHaveLength(65_540);
        expect(modulator.primarySource.curve).toBe(copy.customCurves[65_538]);
        expect(modulator.primarySource.curve).toMatchObject({
            name: "Curve 65538",
            points: curves[65_538].points
        });
    });
});
