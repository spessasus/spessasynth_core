// Assertion tests for the sum of the filter cutoff (SFe 4.0, section 8.1.2):
// InitialFilterFc, its modulators and the envelope and LFO excursions are summed without a clamp in between.
// Only the final cutoff is limited.
import { describe, expect, test } from "vitest";
import {
    type BasicSample,
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../../src";
import { levelDb, loudest } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { readBackSFe } from "../../utils/read_back";

type Generators = Partial<Record<GeneratorType, number>>;

// Noise through the filter, a modulator adds a constant value to the cutoff
const play = (cutoff: number, constant = 0, generators: Generators = {}) =>
    renderLeft(
        makeBank(
            noiseSample(),
            { [GeneratorTypes.initialFilterFc]: cutoff, ...generators },
            (zone) => {
                if (constant !== 0)
                    zone.addModulators(
                        // No controller as both sources is a constant 1
                        [
                            new Modulator(
                                new ModulatorSource(),
                                new ModulatorSource(),
                                GeneratorTypes.initialFilterFc,
                                constant
                            )
                        ]
                    );
            }
        ),
        note(0, 2, 60),
        1
    );
const levelOf = async (rendered: Promise<Float32Array>, from = 0.2) =>
    levelDb(await rendered, from, 1);
// The modulation envelope adds this to the cutoff and holds it
const heldEnvelope = (amount: number) => ({
    [GeneratorTypes.modEnvToFilterFc]: amount,
    [GeneratorTypes.holdModEnv]: 2000
});

describe("the sum isn't limited before the envelope", () => {
    test("above 13500", async () => {
        const summed = await levelOf(play(13_500, 5000, heldEnvelope(-6000)));
        expect(summed).toBeNear(await levelOf(play(12_500)), 0.3);
        // What a limit would give
        expect(summed).toBeGreaterThan((await levelOf(play(7500))) + 6);
    });

    test("above 13500, when the envelope starts in the middle of the note", async () => {
        const late = {
            ...heldEnvelope(-6000),
            [GeneratorTypes.delayModEnv]: -1200
        };
        const summed = await levelOf(play(13_500, 5000, late), 0.8);
        expect(summed).toBeNear(await levelOf(play(12_500), 0.8), 0.5);
    });

    // The setter would limit the 500 itself
    test("below 1500", async () => {
        const bank = makeBank(noiseSample(), heldEnvelope(6000), (zone) =>
            zone.setGenerator(GeneratorTypes.initialFilterFc, 500, false)
        );
        const summed = renderLeft(readBackSFe(bank), note(0, 2, 60), 1);
        expect(await levelOf(summed)).toBeNear(await levelOf(play(6500)), 0.3);
    });

    // Testcase: SC-8820 MG Square converted from Sound Canvas VA, 13299 + 1912 (velocity) - 800 (CC 71)
    test("so a downward modulator still counts", async () => {
        const open = await levelOf(play(13_299, 1112));
        expect(open).toBeGreaterThan((await levelOf(play(13_500))) - 0.5);
        const summed = await levelOf(play(13_299, 1112, heldEnvelope(-2302)));
        expect(summed).toBeNear(await levelOf(play(12_109)), 0.3);
    });
});

// Moves the cutoff sum to another value after half a second of a note, with CC 1
const move = async (
    sample: BasicSample,
    from: number,
    to: number,
    generators: Generators = {}
) =>
    renderLeft(
        makeBank(
            sample,
            { [GeneratorTypes.initialFilterFc]: from, ...generators },
            (zone) => {
                zone.addModulators([
                    new Modulator(
                        new ModulatorSource(
                            MIDIControllers.modulationWheel,
                            ModulatorCurveTypes.linear,
                            true
                        ),
                        new ModulatorSource(),
                        GeneratorTypes.initialFilterFc,
                        to - from
                    )
                ]);
            }
        ),
        [
            ...note(0, 3, 60),
            { time: 0.5, run: (s) => s.controllerChange(0, 1, 127) }
        ],
        3
    );

// The sum can be far outside of the range of the filter. The time it takes to come back must not be heard
describe("a move of the cutoff starts at once", () => {
    const ceiling = { [GeneratorTypes.maxFilterFc]: 6000 };
    for (const [name, outside, inside, to, generators] of [
        ["when it closes from above 13500", 18_000, 13_500, 9000, {}],
        ["when it opens from below 1500", -1000, 1500, 8000, {}],
        ["when it closes from above a ceiling", 13_500, 6000, 2000, ceiling]
    ] satisfies [string, number, number, number, Generators][])
        test(name, async () => {
            const levelSoon = async (from: number) =>
                levelDb(
                    await move(noiseSample(), from, to, generators),
                    0.51,
                    0.54
                );
            expect(await levelSoon(outside)).toBeNear(
                await levelSoon(inside),
                1
            );
        });
});

// The old output of the filter would turn into a growing offset. The sine itself peaks at 0.13
describe("a move of the cutoff far below the audible range doesn't thump", () => {
    for (const [type, name] of [
        "lowpass",
        "highpass",
        "bandpass",
        "peak",
        "notch"
    ].entries())
        test(`in a ${name} filter`, async () => {
            for (const from of [12_000, 7000]) {
                const left = await move(sineSample(), from, -9000, {
                    [GeneratorTypes.filterType]: type
                });
                expect(loudest(left, 0.7, 3), `from ${from}`).toBeLessThan(0.2);
            }
        });
});
