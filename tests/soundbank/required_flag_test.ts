// Assertion tests for the required flag of generators, bit 15 of their number (SFe 4.0, section 7.1).
// A zone with an unknown generator that has the flag is ignored, and a known generator works as if it had no flag.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes, SoundBankLoader } from "../../src";
import { makeBank, sineSample } from "../utils/render_bank";
import { chunkData, findChunk } from "../utils/sf2_file";

const { coarseTune, fineTune, instrument, sampleID } = GeneratorTypes;
const FLAG = 0x80_00;
const UNKNOWN = 200;

// The values that the written generators are found by, and the lowest key of both zones
const GLOBAL = 1;
const LOW = 2;
const HIGH = 3;
const LOW_KEY = 0;
const HIGH_KEY = 60;

// An instrument and a preset with a global zone and two zones each
const bank = makeBank(sineSample());
for (const item of [bank.instruments[0], bank.presets[0]]) {
    item.globalZone.setGenerator(fineTune, GLOBAL);
    const [low] = item.zones;
    const high =
        item === bank.presets[0]
            ? item.createZone(bank.instruments[0])
            : bank.instruments[0].createZone(bank.samples[0]);
    for (const [zone, value] of [
        [low, LOW],
        [high, HIGH]
    ] as const) {
        zone.setGenerator(fineTune, value);
        zone.setGenerator(coarseTune, value);
    }
    low.keyRange = { min: LOW_KEY, max: HIGH_KEY - 1 };
    high.keyRange = { min: HIGH_KEY, max: 127 };
}
const sfe = new Uint8Array(bank.writeSFe());
const sf2 = new Uint8Array(bank.writeSF2());

const LEVELS = [
    ["igen", "an instrument"],
    ["pgen", "a preset"]
] as const;
type Level = (typeof LEVELS)[number][0];

interface Change {
    zone: number;
    /**
     * The generator to change, fineTune by default.
     */
    from?: GeneratorType;
    to: number;
    /**
     * The new value, the same as before by default.
     */
    value?: number;
    /**
     * Moves it behind the sample or the instrument of its zone.
     */
    last?: boolean;
}

/**
 * Loads the file with changed generator numbers.
 * @returns the first key and the fine tuning of every zone that is left, the fine tuning of the global zone,
 * and the one that a note in the low zone plays with, which is the sum of the instrument and the preset.
 */
function load(file: Uint8Array, level: Level, changes: Change[]) {
    const changed = file.slice();
    const data = chunkData(changed, level, findChunk(changed, "pdta"));
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    const find = (type: number, value?: number, from = 0) => {
        for (let i = from; i < data.length; i += 4)
            if (
                view.getUint16(i, true) === type &&
                (value === undefined || view.getInt16(i + 2, true) === value)
            )
                return i;
        throw new Error(`There is no generator ${type}.`);
    };
    for (const { zone, from = fineTune, to, value, last } of changes) {
        const start = find(from, zone);
        view.setUint16(start, to, true);
        if (value !== undefined) view.setInt16(start + 2, value, true);
        if (!last) continue;
        const end = find(
            level === "igen" ? sampleID : instrument,
            undefined,
            start
        );
        const record = data.slice(start, start + 4);
        data.copyWithin(start, start + 4, end + 4);
        data.set(record, end);
    }
    const loaded = SoundBankLoader.fromArrayBuffer(changed.buffer);
    expect(loaded.instruments).toHaveLength(1);
    expect(loaded.presets).toHaveLength(1);
    const { zones, globalZone } =
        level === "igen" ? loaded.instruments[0] : loaded.presets[0];
    return {
        zones: zones.map((z) => [z.keyRange.min, z.getGenerator(fineTune, 0)]),
        global: globalZone.getGenerator(fineTune, 0),
        played: loaded.presets[0]
            .getVoiceParameters(LOW_KEY, 100)
            .map((v) => v.generators[fineTune])
    };
}

for (const [level, name] of LEVELS)
    describe(`in ${name} of an SFe file`, () => {
        const low = [LOW_KEY, LOW];
        const high = [HIGH_KEY, HIGH];

        test("nothing is ignored without the flag", () => {
            expect(load(sfe, level, [])).toEqual({
                zones: [low, high],
                global: GLOBAL,
                played: [2 * LOW]
            });
        });

        test("an unknown generator without the flag is ignored, but not its zone", () => {
            expect(
                load(sfe, level, [{ zone: LOW, to: UNKNOWN }]).zones
            ).toEqual([[LOW_KEY, 0], high]);
        });

        // 14 and 60 are the unused and the terminal generator of SoundFont 2, which count as unknown
        for (const type of [UNKNOWN, 14, 60, 0x7f_ff])
            test(`the unknown generator ${type} with the flag ignores only its zone`, () => {
                expect(
                    load(sfe, level, [{ zone: LOW, to: FLAG | type }])
                ).toEqual({ zones: [high], global: GLOBAL, played: [] });
                expect(
                    load(sfe, level, [{ zone: HIGH, to: FLAG | type }])
                ).toEqual({ zones: [low], global: GLOBAL, played: [2 * LOW] });
            });

        test("the global zone with such a generator ignores every zone", () => {
            expect(
                load(sfe, level, [{ zone: GLOBAL, to: FLAG | UNKNOWN }])
            ).toEqual({ zones: [], global: 0, played: [] });
        });

        test("the same generator without the flag doesn't bring the zone back", () => {
            expect(
                load(sfe, level, [
                    { zone: LOW, to: FLAG | UNKNOWN },
                    { zone: LOW, from: coarseTune, to: UNKNOWN }
                ]).zones
            ).toEqual([high]);
        });

        test("the flag does nothing on a generator that core knows", () => {
            expect(
                load(
                    sfe,
                    level,
                    [GLOBAL, LOW, HIGH].map((zone) => ({
                        zone,
                        to: FLAG | fineTune
                    }))
                )
            ).toEqual(load(sfe, level, []));
        });

        test("the later one of two counts, whichever has the flag", () => {
            for (const [first, second] of [
                [FLAG, 0],
                [0, FLAG]
            ])
                expect(
                    load(sfe, level, [
                        { zone: LOW, to: first | fineTune },
                        {
                            zone: LOW,
                            from: coarseTune,
                            to: second | fineTune,
                            value: 50
                        }
                    ]).played
                ).toEqual([50 + LOW]);
        });

        test("everything after the index is ignored", () => {
            for (const to of [FLAG | UNKNOWN, FLAG | fineTune])
                expect(
                    load(sfe, level, [{ zone: LOW, to, last: true }]).zones
                ).toEqual([[LOW_KEY, 0], high]);
        });
    });

// Bit 15 is a part of the number there, so both are unknown generators (SoundFont 2.04, section 8.1.2)
for (const [level, name] of LEVELS)
    test(`in ${name} of an SF2 file, only the generator with bit 15 is ignored`, () => {
        for (const type of [UNKNOWN, fineTune])
            expect(
                load(
                    sf2,
                    level,
                    [GLOBAL, LOW].map((zone) => ({ zone, to: FLAG | type }))
                )
            ).toEqual({
                zones: [
                    [LOW_KEY, 0],
                    [HIGH_KEY, HIGH]
                ],
                global: 0,
                played: [LOW]
            });
    });
