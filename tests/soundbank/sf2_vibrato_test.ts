// Assertion tests for the modulation wheel vibrato in SF2 files (SFe 4.0, sections 9.1 and 9.2).
// SF2 has no Modulation Depth Range. A vibrato that follows the range is written without it and with a 32nd of its
// Amount, and the reader turns every such vibrato back.
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../src";
import { fromCC, linearCC, vibrato } from "../utils/modulators";
import { readBackSF2 } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { modulatorRecords } from "../utils/sf2_file";

const { initialFilterFc, modLfoToPitch, vibLfoToPitch } = GeneratorTypes;
const { expression, modulationWheel } = MIDIControllers;
const { linear, concave, convex, switch: step } = ModulatorCurveTypes;
const RANGE = ModulatorControllerSources.modulationDepthRange;

const bankWith = (...modulators: Modulator[]) =>
    makeBank(sineSample(), {}, (zone) => {
        zone.addModulators(...modulators);
    });
const modulatorsIn = (bank: BasicSoundBank) =>
    bank.instruments[0].zones[0].modulators.map(String);

describe("writing", () => {
    test("a vibrato has a 32nd of its amount in the file and comes back", () => {
        const bank = bankWith(vibrato(1600), vibrato(3200, modLfoToPitch));
        const file = new Uint8Array(bank.writeSF2());
        // CC 1 is the source 0x81
        expect(modulatorRecords(file, "imod")).toEqual([
            [0x81, vibLfoToPitch, 50, 0, 0],
            [0x81, modLfoToPitch, 100, 0, 0]
        ]);
        expect(modulatorsIn(readBackSF2(bank))).toEqual(modulatorsIn(bank));
        expect(bank.getSF2Losses().modulators).toBe(0);
    });

    // A half goes up, and the reader takes no more than 1023
    for (const [amount, stored] of [
        [16, 1],
        [-16, 0],
        [48, 2],
        [-48, -1],
        [1650, 52],
        [100_000, 1023]
    ])
        test(`an amount of ${amount} comes back as ${stored} * 32, which is counted as lost`, () => {
            const bank = bankWith(vibrato(amount));
            const file = new Uint8Array(bank.writeSF2());
            expect(modulatorRecords(file, "imod")[0][2]).toBe(stored);
            expect(modulatorsIn(readBackSF2(bank))).toEqual([
                String(vibrato(stored * 32))
            ]);
            expect(bank.getSF2Losses().modulators).toBe(1);
        });

    test("the wheel can have any curve, polarity, direction and transform", () => {
        const wheel = new ModulatorSource(
            modulationWheel,
            convex,
            true,
            true,
            true
        );
        const bank = bankWith(
            new Modulator(
                wheel,
                new ModulatorSource(RANGE),
                vibLfoToPitch,
                1600,
                2
            )
        );
        expect(modulatorsIn(readBackSF2(bank))).toEqual(modulatorsIn(bank));
    });

    const overRange = (range: ModulatorSource, source = linearCC(1)) =>
        new Modulator(source, range, vibLfoToPitch, 1600);
    for (const [name, modulator] of [
        ["another destination", vibrato(1600, initialFilterFc)],
        [
            "another controller",
            overRange(new ModulatorSource(RANGE), linearCC(expression))
        ],
        [
            "the range as its source",
            overRange(new ModulatorSource(), new ModulatorSource(RANGE))
        ],
        [
            "a bipolar range",
            overRange(new ModulatorSource(RANGE, linear, false, true))
        ],
        [
            "a negative range",
            overRange(new ModulatorSource(RANGE, linear, false, false, true))
        ],
        ["a concave range", overRange(new ModulatorSource(RANGE, concave))],
        ["a switch range", overRange(new ModulatorSource(RANGE, step))]
    ] as const)
        test(`a modulator with ${name} is left out and counted as lost`, () => {
            const bank = bankWith(modulator);
            expect(modulatorsIn(readBackSF2(bank))).toEqual([]);
            expect(bank.getSF2Losses().modulators).toBe(1);
        });
});

describe("reading", () => {
    for (const [amount, destination, name] of [
        [50, vibLfoToPitch, "vibLfoToPitch"],
        [-1023, modLfoToPitch, "modLfoToPitch"]
    ] as const)
        test(`the wheel to ${name} with ${amount} gets the range and 32 times the amount`, () => {
            const bank = bankWith(fromCC(modulationWheel, destination, amount));
            expect(modulatorsIn(readBackSF2(bank))).toEqual([
                String(vibrato(amount * 32, destination))
            ]);
        });

    for (const [name, modulator] of [
        ["an amount above 1023", fromCC(modulationWheel, vibLfoToPitch, 1100)],
        ["another destination", fromCC(modulationWheel, initialFilterFc, 50)]
    ] as const)
        test(`the wheel with ${name} stays as it is`, () => {
            expect(modulatorsIn(readBackSF2(bankWith(modulator)))).toEqual([
                String(modulator)
            ]);
        });
});
