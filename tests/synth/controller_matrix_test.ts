// Assertion tests for the controller matrix of GS and XG, which says what the controllers of a part change.
// The ranges are those of the manuals, a value and its controller scale them linearly.
import { describe, expect, test } from "vitest";
import {
    GeneratorTypes,
    type MIDIController,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../src";
import { frequency, levelDb } from "../utils/measure_audio";
import { GS_RESET } from "../utils/midi_file";
import {
    makeBank,
    note,
    renderLeft,
    sineSample,
    synthWith
} from "../utils/render_bank";

type Step = (synth: SpessaSynthProcessor) => void;
// The parameters of part 1
const gs =
    (address: number, value: number): Step =>
    (synth) => {
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x21, address, [value]));
    };
const xg =
    (address: number, value: number): Step =>
    (synth) => {
        synth.systemExclusive(MIDIUtils.xg(0x08, 0x00, address, [value]));
    };
const cc =
    (controller: number, value: number): Step =>
    (synth) => {
        synth.controllerChange(0, controller as MIDIController, value);
    };
const wheelUp =
    (key?: number): Step =>
    (synth) => {
        synth.pitchWheel(0, 16_383, key);
    };

// A sine of 440 Hz after the steps
const sine = makeBank(sineSample());
const play = (steps: Step[], seconds = 0.4, bank = sine) =>
    renderLeft(
        bank,
        [
            {
                time: 0,
                run: (synth) => {
                    for (const step of steps) step(synth);
                }
            },
            ...note(0.01)
        ],
        seconds
    );
const normalLevel = levelDb(await play([]), 0.15, 0.4);
// The change of the level in dB, and of the pitch in semitones
const levelAfter = async (...steps: Step[]) =>
    levelDb(await play(steps), 0.15, 0.4) - normalLevel;
const pitchAfter = async (...steps: Step[]) =>
    12 * Math.log2(frequency(await play(steps), 0.15, 0.4) / 440);

describe("GS", () => {
    describe("the modulation wheel changes the amplitude by 100 % either way", () => {
        for (const [value, wheel, change] of [
            // 63 / 64 of 100 %, so 1.98 times the level
            [127, 127, 5.95],
            [127, 64, 3.48],
            [0, 64, -6.09]
        ])
            test(`${value} with the wheel at ${wheel} is ${change} dB`, async () => {
                expect(
                    await levelAfter(gs(0x02, value), cc(1, wheel))
                ).toBeNear(change, 0.1);
            });

        test("0 with the wheel at 127 is silence", async () => {
            expect(await levelAfter(gs(0x02, 0), cc(1, 127))).toBeLessThan(-60);
        });
    });

    test("CC 17 changes the pitch by a semitone per step", async () => {
        const up = await pitchAfter(gs(0x50, 0x58), cc(17, 127));
        expect(up).toBeNear(24, 0.05);
        const halfwayDown = await pitchAfter(gs(0x50, 0x28), cc(17, 64));
        expect(halfwayDown).toBeNear(-12.09, 0.05);
    });

    test("CC 17 and the channel pressure add up without a limit", async () => {
        const pitch = await pitchAfter(
            gs(0x50, 0x28),
            gs(0x20, 0x34),
            cc(17, 127),
            (synth) => {
                synth.channelPressure(0, 127);
            }
        );
        expect(pitch).toBeNear(-36, 0.05);
    });

    // The table has a row for CC1, whichever controller that is
    test("CC1 CONTROLLER NUMBER takes the value that its controller has already", async () => {
        const pitch = await pitchAfter(gs(0x40, 0x58), cc(20, 127), (synth) => {
            synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x1f, [20]));
        });
        expect(pitch).toBeNear(24, 0.05);
    });

    // Verified on an SC-88Pro
    test("the pitch wheel does nothing with a range below the middle, until RPN 0 sets one", async () => {
        const without = await pitchAfter(gs(0x10, 0x30), wheelUp());
        expect(without).toBeNear(0, 0.05);
        const rangeOf2 = [cc(101, 0), cc(100, 0), cc(6, 2)];
        const after = await pitchAfter(gs(0x10, 0x34), ...rangeOf2, wheelUp());
        expect(after).toBeNear(2, 0.05);
    });

    test("the range of the pitch wheel leaves the controllers of XG alone", async () => {
        const pitch = await pitchAfter(
            xg(0x5a, 0x58),
            gs(0x10, 0x42),
            cc(16, 127)
        );
        expect(pitch).toBeNear(24, 0.05);
    });

    test("the pitch wheel of one key only changes the amplitude of this key", async () => {
        const amplitude = gs(0x12, 127);
        expect(await levelAfter(amplitude, wheelUp(69))).toBeNear(5.95, 0.1);
        expect(await levelAfter(amplitude, wheelUp(60))).toBeNear(0, 0.1);
        // The one of the channel is for all keys again
        expect(await levelAfter(amplitude, wheelUp(60), wheelUp())).toBeNear(
            5.95,
            0.1
        );
    });

    test("a reset turns it off", async () => {
        const change = await levelAfter(gs(0x02, 127), cc(1, 127), (synth) => {
            synth.systemExclusive(GS_RESET);
        });
        expect(change).toBeNear(0, 0.1);
    });

    describe("CC 17 can make a tremolo with LFO 1", () => {
        // 50 % of the amplitude
        const tremolo = [gs(0x56, 0x40), cc(17, 127)];
        // The changes in dB, in steps of 2.5 ms
        const levelsOf = (left: Float32Array, from: number, to: number) => {
            const levels = new Array<number>();
            for (let t = from; t < to; t += 0.0025)
                levels.push(levelDb(left, t, t + 0.0025) - normalLevel);
            return levels;
        };

        for (const [name, bank] of [
            ["from half the amplitude to 1.5 times of it", sine],
            [
                "which starts with the note, also when the LFO of the sound starts late",
                makeBank(sineSample(), {
                    [GeneratorTypes.delayVibLFO]: 1200,
                    [GeneratorTypes.fadeVibLFO]: 1200
                })
            ]
        ] as const)
            test(name, async () => {
                const left = await play(tremolo, 0.4, bank);
                const levels = levelsOf(left, 0.05, 0.4);
                expect(Math.max(...levels)).toBeNear(3.55, 0.3);
                expect(Math.min(...levels)).toBeNear(-6.09, 0.6);
            });

        for (const [value, rate] of [
            [64, 8],
            [96, 13],
            [127, 18]
        ])
            test(`with ${rate} Hz when the vibrato rate (CC 76) is ${value}`, async () => {
                const left = await play([...tremolo, cc(76, value)], 1.3);
                const levels = levelsOf(left, 0.2, 1.2);
                // How often it gets louder than normal in this second
                const count = levels.filter(
                    (level, i) => i > 0 && levels[i - 1] <= 0 && level > 0
                ).length;
                expect(count).toBeNear(rate, 1);
            });
    });
});

describe("XG", () => {
    test("CC 16 changes the pitch by a semitone per step", async () => {
        const up = await pitchAfter(xg(0x5a, 0x58), cc(16, 127));
        expect(up).toBeNear(24, 0.05);
        const down = await pitchAfter(xg(0x5a, 0x34), cc(16, 127));
        expect(down).toBeNear(-12, 0.05);
    });

    test("CC 16 changes the amplitude from -96 dB to 6 dB", async () => {
        const up = await levelAfter(xg(0x5c, 127), cc(16, 127));
        // 63 / 64 of 6 dB
        expect(up).toBeNear(5.91, 0.15);
        const halfwayDown = await levelAfter(xg(0x5c, 32), cc(16, 127));
        expect(halfwayDown).toBeNear(-48, 0.15);
        const down = await levelAfter(xg(0x5c, 0), cc(16, 127));
        expect(down).toBeLessThan(-60);
    });
});

describe("a snapshot", () => {
    // Of another synthesizer after the steps
    const apply =
        (...steps: Step[]): Step =>
        (synth) => {
            const other = synthWith(sine);
            for (const step of steps) step(other);
            // It goes through postMessage in the browser
            synth.applySnapshot(structuredClone(other.getSnapshot()));
        };

    test.each([
        ["GS", 5.95, [gs(0x02, 127), cc(1, 127)]],
        ["XG", 5.91, [xg(0x5c, 127), cc(16, 127)]]
    ])("brings the one of %s with it", async (_, change, steps) => {
        expect(await levelAfter(apply(...steps))).toBeNear(change, 0.1);
    });

    test("without one turns it off", async () => {
        const change = await levelAfter(gs(0x02, 127), apply(cc(1, 127)));
        expect(change).toBeNear(0, 0.1);
    });
});
