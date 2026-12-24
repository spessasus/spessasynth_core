// Assertion tests for the modulators with a custom curve in an SFe file (SFe 4.0, section 5.5.1).
// They have the extended flag, bit 15 of the transform. Each of them takes the next record of 16 bytes, which has the
// Numbers of its curves. The records are in the xdta list, and in XMOD for the default modulators.
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    IndexedByteArray,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../src";
import {
    MOD_BYTE_SIZE,
    XMOD_BYTE_SIZE
} from "../../src/soundbank/basic_soundbank/modulator";
import { readModulators } from "../../src/soundbank/soundfont/read/modulators";
import {
    writeDword,
    writeWord
} from "../../src/utils/byte_functions/little_endian";
import { RIFFChunk } from "../../src/utils/riff_chunk";
import { fromCC, linearCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { chunkData, modulatorRecords } from "../utils/sf2_file";

const { fineTune, invalid, pan } = GeneratorTypes;
const { undefinedCC20, undefinedCC21 } = MIDIControllers;

const curveA = new CustomCurve(
    [
        { x: 0, y: 0 },
        { x: 16_384, y: 16_384 }
    ],
    "A"
);
const curveB = new CustomCurve(
    [
        { x: 0, y: 16_384 },
        { x: 16_384, y: 0 }
    ],
    "B"
);

const FLAG = 0x80_00;
// CC 20 as a linear source and as one with a custom curve
const LINEAR = 0x80 | 20;
const CUSTOM = LINEAR | (ModulatorCurveTypes.custom << 10);

describe("reading", () => {
    interface RawModulator {
        source: number;
        amountSource?: number;
        transform: number;
    }
    // The numbers of the two curves, and the reserved bytes
    interface RawRecord {
        curve: number;
        amountCurve?: number;
        reserved?: number[];
    }
    const plain = { source: LINEAR, transform: 0 };
    const curved = { source: CUSTOM, transform: FLAG };

    function recordChunk(records: RawRecord[]) {
        const data = new IndexedByteArray(
            (records.length + 1) * XMOD_BYTE_SIZE
        );
        for (const [
            i,
            { curve, amountCurve = 0, reserved = [] }
        ] of records.entries()) {
            data.currentIndex = i * XMOD_BYTE_SIZE;
            writeDword(data, curve);
            writeDword(data, amountCurve);
            data.set(reserved, data.currentIndex);
        }
        data.currentIndex = 0;
        return new RIFFChunk("imod", data.length, data);
    }

    // Reads the modulators and gives the name of the curve that each one has now, "-" for none, or "ignored"
    function read(
        modulators: RawModulator[],
        records?: RIFFChunk,
        curves: (CustomCurve | undefined)[] = [curveA, curveB],
        isSFe = true
    ) {
        const data = new IndexedByteArray(
            (modulators.length + 1) * MOD_BYTE_SIZE
        );
        for (const { source, amountSource = 0, transform } of modulators)
            for (const word of [source, fineTune, 100, amountSource, transform])
                writeWord(data, word);
        data.currentIndex = 0;
        const chunk = new RIFFChunk("imod", data.length, data);
        return readModulators(chunk, isSFe, curves, records).map((m) => {
            if (m.destination === invalid) return "ignored";
            const { curve } = m.usesCustomCurve
                ? m.primarySource
                : { curve: undefined };
            return curve instanceof CustomCurve ? curve.name : "-";
        });
    }

    test("a modulator with the flag takes the next record, in order", () => {
        expect(
            read(
                [plain, curved, plain, curved],
                recordChunk([{ curve: 1 }, { curve: 0 }])
            )
        ).toEqual(["-", "B", "-", "A"]);
    });

    test("only the terminal record is needed without custom curves", () => {
        expect(read([plain, plain], recordChunk([]))).toEqual(["-", "-"]);
    });

    test("a custom curve without the flag is ignored", () => {
        expect(
            read([{ ...curved, transform: 0 }, plain], recordChunk([]))
        ).toEqual(["ignored", "-"]);
    });

    describe("ignores every modulator with the flag", () => {
        const bytes = (size: number) =>
            new RIFFChunk("imod", size, new IndexedByteArray(size));
        for (const [name, records] of [
            ["when one record is missing", recordChunk([{ curve: 0 }])],
            [
                "when there is one record more",
                recordChunk([{ curve: 0 }, { curve: 0 }, { curve: 0 }])
            ],
            ["without the chunk", undefined],
            // Records of 10 bytes, like in an early draft
            ["when the records have another size", bytes(30)],
            ["when the last record isn't whole", bytes(42)]
        ] as const)
            test(name, () => {
                expect(read([curved, plain, curved], records)).toEqual([
                    "ignored",
                    "-",
                    "ignored"
                ]);
            });
    });

    describe("ignores only the modulator that has", () => {
        const reserved = (index: number) =>
            Array.from({ length: 8 }, (_, i) => (i === index ? 1 : 0));
        for (const [name, modulator, record] of [
            [
                "something in the first reserved byte",
                curved,
                { curve: 0, reserved: reserved(0) }
            ],
            [
                "something in the last reserved byte",
                curved,
                { curve: 0, reserved: reserved(7) }
            ],
            ["a curve that doesn't exist", curved, { curve: 9 }],
            [
                "the flag without a custom curve",
                { source: LINEAR, transform: FLAG },
                { curve: 0 }
            ],
            [
                "an unknown transform",
                { source: CUSTOM, transform: FLAG | 9 },
                { curve: 0 }
            ]
        ] satisfies [string, RawModulator, RawRecord][])
            test(`${name}, it still takes its record`, () => {
                expect(
                    read(
                        [curved, modulator, curved],
                        recordChunk([{ curve: 0 }, record, { curve: 1 }])
                    )
                ).toEqual(["A", "ignored", "B"]);
            });
    });

    test("the number for a source without a custom curve doesn't matter", () => {
        expect(
            read(
                [{ ...curved, amountSource: 0x80 | 5 }],
                recordChunk([{ curve: 1, amountCurve: 77 }])
            )
        ).toEqual(["B"]);
    });

    test("the numbers can be above 65535", () => {
        const curves = new Array<CustomCurve | undefined>();
        curves[70_000] = curveB;
        curves[65_536] = curveA;
        expect(
            read(
                [curved, curved],
                recordChunk([{ curve: 70_000 }, { curve: 65_536 }]),
                curves
            )
        ).toEqual(["B", "A"]);
    });

    test("in SF2 the flag is only an unknown transform", () => {
        expect(
            read(
                [{ source: LINEAR, transform: FLAG }, plain],
                undefined,
                [],
                false
            )
        ).toEqual(["ignored", "-"]);
    });
});

describe("a bank", () => {
    const withCurve = (curve: CustomCurve, transform: 0 | 2 = 0) =>
        new Modulator(
            new ModulatorSource(undefinedCC21, curve, true),
            new ModulatorSource(),
            fineTune,
            200,
            transform
        );
    const modulators = [
        fromCC(undefinedCC20, pan, 100),
        // The absolute transform is in the lower bits
        withCurve(curveA, 2),
        fromCC(undefinedCC20, fineTune, 10),
        new Modulator(
            linearCC(undefinedCC20),
            new ModulatorSource(undefinedCC21, curveB, true),
            pan,
            30
        )
    ];
    const defaultModulators = [
        withCurve(curveB),
        fromCC(undefinedCC20, pan, 5)
    ];
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        zone.addModulators(...modulators);
        b.defaultModulators = defaultModulators;
        b.addCustomCurves([curveA, curveB]);
    });
    // An SF2 file has the xdta list only with a name that doesn't fit into pdta
    bank.presets[0].name = "A preset name that is longer than 20";
    const sfe = new Uint8Array(bank.writeSFe());
    const transformsIn = (file: Uint8Array, id: "DMOD" | "imod") =>
        modulatorRecords(file, id).map((record) => record[4]);

    test("comes back from SFe with the same modulators and curves", () => {
        const read = readBackSFe(bank);
        const { modulators: readList } = read.instruments[0].zones[0];
        expect(readList.map(String)).toEqual(modulators.map(String));
        expect(readList[1].primarySource.curve).toMatchObject({
            points: curveA.points
        });
        expect(readList[3].secondarySource.curve).toMatchObject({
            points: curveB.points
        });
        expect(read.defaultModulators.map(String)).toEqual(
            defaultModulators.map(String)
        );
    });

    test("has the flag and a record of 16 bytes only for the custom curves", () => {
        expect(transformsIn(sfe, "imod")).toEqual([0, FLAG | 2, 0, FLAG]);
        expect(transformsIn(sfe, "DMOD")).toEqual([FLAG, 0]);
        // The xdta list is in front of pdta. Both chunks have a terminal record
        expect(chunkData(sfe, "imod")).toHaveLength(3 * 16);
        expect(chunkData(sfe, "XMOD")).toHaveLength(2 * 16);
    });

    test("has no flag and no records in SF2, the modulators with a curve are missing", () => {
        const sf2 = new Uint8Array(bank.writeSF2());
        expect(transformsIn(sf2, "imod")).toEqual([0, 0]);
        // Only the terminal, which has 10 bytes in SF2
        expect(chunkData(sf2, "imod")).toHaveLength(10);
        expect(readBackSF2(bank).presets[0].name).toBe(bank.presets[0].name);
    });
});
