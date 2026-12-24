// Assertion tests for the extended modulator records (xdta pmod, xdta imod and XMOD). They are sparse:
// One record per modulator with a custom curve, in order, then the terminal. A wrong count ignores them all.
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    IndexedByteArray,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource,
    type ModulatorSourceIndex
} from "../../../src";
import {
    MOD_BYTE_SIZE,
    XMOD_BYTE_SIZE
} from "../../../src/soundbank/basic_soundbank/modulator";
import { readModulators } from "../../../src/soundbank/soundfont/read/modulators";
import { RIFFChunk } from "../../../src/utils/riff_chunk";
import { makeBank, sineSample } from "../../utils/render_bank";
import { readBackSFe } from "./read_back";

const rising = new CustomCurve(
    [
        { x: 0, y: 0 },
        { x: 16_383, y: 16_384 }
    ],
    "Rising"
);
const falling = new CustomCurve(
    [
        { x: 0, y: 16_384 },
        { x: 16_383, y: 0 }
    ],
    "Falling"
);
const curves = [rising, falling];

const plain = (cc: ModulatorSourceIndex) =>
    new Modulator(
        new ModulatorSource(cc, ModulatorCurveTypes.linear, true),
        new ModulatorSource(),
        GeneratorTypes.pan,
        100
    );
// A plain one, a curve in the source, a plain one, a curve in the amount source
const makeModulators = () => [
    plain(20),
    new Modulator(
        new ModulatorSource(21, rising, true),
        new ModulatorSource(),
        GeneratorTypes.pan,
        200
    ),
    plain(22),
    new Modulator(
        new ModulatorSource(23, ModulatorCurveTypes.linear, true),
        new ModulatorSource(24, falling, true),
        GeneratorTypes.fineTune,
        30
    )
];

// Both chunks end with an empty terminal record
function readChunks(modulators: Modulator[], extended: Modulator[]) {
    const data = new IndexedByteArray((modulators.length + 1) * MOD_BYTE_SIZE);
    for (const m of modulators) m.write(data, undefined, true);
    data.currentIndex = 0;
    const records = new IndexedByteArray(
        (extended.length + 1) * XMOD_BYTE_SIZE
    );
    for (const m of extended)
        m.writeExtended(records, (c) => curves.indexOf(c as CustomCurve));
    records.currentIndex = 0;
    return readModulators(
        new RIFFChunk("imod", data.length, data),
        true,
        curves,
        new RIFFChunk("imod", records.length, records)
    );
}

describe("reading", () => {
    const modulators = makeModulators();
    const withCurves = modulators.filter((m) => m.usesCustomCurve);

    test("gives each modulator with a custom curve its own record, in order", () => {
        const read = readChunks(modulators, withCurves);
        expect(read.map(String)).toEqual(modulators.map(String));
        expect(read[1].primarySource.curve).toBe(rising);
        expect(read[3].secondarySource.curve).toBe(falling);
    });

    for (const [name, extended] of [
        ["one record is missing", withCurves.slice(0, 1)],
        ["every modulator has a record", modulators]
    ] as const)
        test(`ignores the modulators with a custom curve when ${name}`, () => {
            const { invalid, pan } = GeneratorTypes;
            const read = readChunks(modulators, [...extended]);
            expect(read.map((m) => m.destination)).toEqual([
                pan,
                invalid,
                pan,
                invalid
            ]);
        });

    // SF2 with extended limits has such a list
    test("needs only the terminal when there are no custom curves", () => {
        const read = readChunks([plain(20), plain(22)], []);
        expect(read.map(String)).toEqual([plain(20), plain(22)].map(String));
    });
});

describe("a bank", () => {
    const modulators = makeModulators();
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        zone.addModulators(...modulators);
        b.addCustomCurves(curves);
    });

    test("comes back from SFe with the curves of its modulators", () => {
        const read = readBackSFe(bank).instruments[0].zones[0].modulators;
        expect(read.map(String)).toEqual(modulators.map(String));
        expect(read[1].primarySource.curve).toMatchObject({
            points: rising.points
        });
        expect(read[3].secondarySource.curve).toMatchObject({
            points: falling.points
        });
    });

    test("has only two records and the terminal in its file", () => {
        const file = new Uint8Array(bank.writeSFe());
        // The xdta list is in the INFO list, so its imod is the first one in the file
        const name = [0x69, 0x6d, 0x6f, 0x64]; // "imod"
        const start = file.findIndex((_, i) =>
            name.every((byte, j) => file[i + j] === byte)
        );
        const size = new DataView(file.buffer).getUint32(start + 4, true);
        expect(size).toBe(3 * XMOD_BYTE_SIZE);
    });
});
