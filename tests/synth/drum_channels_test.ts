// Assertion tests for drum channels: what makes a channel one, and which drum kit it plays (SFe 4.0, section 11.2).
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../src";
import { bankOfPatches, type TestPatch } from "../utils/bank_of_patches";
import { frequency } from "../utils/measure_audio";
import { GM2_ON, GM_ON, GS_RESET, XG_ON } from "../utils/midi_file";
import {
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";
import { renderFor } from "../utils/run_sequencer";

const {
    bankSelect,
    dataEntryLSB,
    dataEntryMSB,
    monoModeOn,
    registeredParameterLSB,
    registeredParameterMSB
} = MIDIControllers;

// Programs 0 and 1 in melodic, GM/GS and XG banks
const PATCHES: TestPatch[] = [
    [0, 0, 0, false],
    [0, 0, 1, false],
    [0, 0, 0, true],
    [0, 0, 1, true],
    [127, 0, 0, false]
];
const MELODIC = PATCHES.slice(0, 2);
const bank = bankOfPatches(PATCHES);

function synthIn(system: number[], b: BasicSoundBank = bank) {
    const synth = synthWith(b);
    synth.systemExclusive(system);
    return synth;
}
function select(
    synth: SpessaSynthProcessor,
    channel: number,
    bankMSB: number,
    program: number
) {
    synth.controllerChange(channel, bankSelect, bankMSB);
    synth.programChange(channel, program);
}
// The two messages that turn a channel (0 to 8 here) into a drum channel and back
const useForRhythmPart = (channel: number, map: number) =>
    MIDIUtils.gs(0x40, 0x11 + channel, 0x15, [map]);
const partMode = (channel: number) => MIDIUtils.xg(0x08, channel, 0x07, [1]);

const stateOf = (synth: SpessaSynthProcessor, channel: number) => {
    const { drumChannel, midiParameters, patch, preset } =
        synth.midiChannels[channel];
    return {
        isDrum: drumChannel,
        bankMSB: patch.bankMSB,
        map: midiParameters.drumMap,
        preset: preset?.name
    };
};

describe("after a reset, only channel 10 is a drum channel", () => {
    for (const [name, system, bankMSB, map] of [
        ["GM", GM_ON, 0, 1],
        ["GM2", GM2_ON, 120, 1],
        ["GS", GS_RESET, 0, 1],
        // Map 2 is the drum setup 1 of XG
        ["XG", XG_ON, 127, 2]
    ] as const)
        test(`in ${name} with the bank MSB ${bankMSB} and the map ${map}`, () => {
            const synth = synthIn([...system]);
            expect(stateOf(synth, 9)).toMatchObject({
                isDrum: true,
                bankMSB,
                map
            });
            const others = synth.midiChannels.filter((c) => c.drumChannel);
            expect(others).toHaveLength(1);
            expect(stateOf(synth, 0)).toMatchObject({ isDrum: false, map: 0 });
        });
});

describe("the bank MSB of channel 10", () => {
    test("in XG is only received when it is 120, 126 or 127", () => {
        const synth = synthIn(XG_ON);
        const received = [0, 1, 120, 121, 126, 64, 127].map((bankMSB) => {
            synth.controllerChange(9, bankSelect, bankMSB);
            return stateOf(synth, 9).bankMSB;
        });
        expect(received).toEqual([127, 127, 120, 120, 126, 126, 127]);
    });

    test("in GM2 makes it melodic with 121", () => {
        const synth = synthIn(GM2_ON);
        select(synth, 9, 121, 0);
        expect(stateOf(synth, 9)).toMatchObject({
            isDrum: false,
            bankMSB: 121
        });
    });

    // XG has effect sounds there
    describe("of 126", () => {
        const withEffects = bankOfPatches([...PATCHES, [126, 0, 0, false]]);

        test("in XG plays the preset of the bank, which is melodic", () => {
            const synth = synthIn(XG_ON, withEffects);
            select(synth, 9, 126, 0);
            expect(stateOf(synth, 9)).toMatchObject({
                isDrum: false,
                preset: "126:0:0"
            });
        });

        test("in XG plays drums without such a preset", () => {
            const synth = synthIn(XG_ON, withEffects);
            select(synth, 9, 126, 1);
            expect(stateOf(synth, 9)).toMatchObject({
                isDrum: true,
                preset: "0:0:1 drums"
            });
        });

        test("is melodic on the other channels and in GM2", () => {
            const xg = synthIn(XG_ON);
            select(xg, 0, 126, 0);
            expect(stateOf(xg, 0).isDrum).toBe(false);
            const gm2 = synthIn(GM2_ON);
            select(gm2, 9, 126, 0);
            expect(stateOf(gm2, 9).isDrum).toBe(false);
        });
    });
});

describe("the GS and XG part modes", () => {
    // Verified on hardware
    test("work in GM too, and the second one changes nothing", () => {
        const synth = synthIn(GM_ON);
        synth.programChange(2, 1);
        synth.systemExclusive(useForRhythmPart(2, 1));
        synth.systemExclusive(partMode(2));
        expect(stateOf(synth, 2)).toMatchObject({
            isDrum: true,
            map: 1,
            preset: "0:0:0 drums"
        });
    });

    // Verified on 88emu (SC-88, SC-88Pro and SC-8850)
    test("select program 0 in GS, also with the map the channel already has", () => {
        const synth = synthIn(GS_RESET);
        for (const map of [1, 1, 2, 2]) {
            synth.systemExclusive(useForRhythmPart(2, map));
            expect(stateOf(synth, 2).preset).toBe("0:0:0 drums");
            synth.programChange(2, 1);
            expect(stateOf(synth, 2).preset).toBe("0:0:1 drums");
        }
        for (let i = 0; i < 2; i++) {
            synth.systemExclusive(useForRhythmPart(2, 0));
            expect(stateOf(synth, 2)).toMatchObject({
                bankMSB: 0,
                preset: "0:0:0"
            });
            select(synth, 2, 8, 1);
        }
    });

    // Verified on 88emu, for all three devices that have a tone map
    test("keep the tone map in GS", () => {
        const synth = synthIn(GS_RESET);
        synth.controllerChange(2, MIDIControllers.bankSelectLSB, 3);
        synth.programChange(2, 1);
        for (const map of [1, 2, 0]) {
            synth.systemExclusive(useForRhythmPart(2, map));
            expect(synth.midiChannels[2].patch.bankLSB).toBe(3);
        }
    });

    describe("with a locked drum map act like one that repeats it", () => {
        const messages = {
            "USE FOR RHYTHM PART": (map: number) => useForRhythmPart(2, map),
            "XG PART MODE": (map: number) => MIDIUtils.xg(0x08, 2, 0x07, [map])
        };
        for (const [name, message] of Object.entries(messages))
            for (const [system, reset] of [
                ["GS", GS_RESET],
                ["GM2", GM2_ON],
                ["XG", XG_ON]
            ] as const)
                test(`${name} in ${system}, also after a reset`, () => {
                    const synth = synthIn([...reset]);
                    const channel = synth.midiChannels[2];
                    const melodic = stateOf(synth, 2);
                    expect(melodic).toMatchObject({ isDrum: false, map: 0 });
                    channel.lockMIDIParameter("drumMap", true);
                    synth.systemExclusive(message(1));
                    expect(stateOf(synth, 2)).toEqual(melodic);

                    channel.lockMIDIParameter("drumMap", false);
                    synth.systemExclusive(message(1));
                    const drums = stateOf(synth, 2);
                    expect(drums).toMatchObject({ isDrum: true, map: 1 });
                    channel.lockMIDIParameter("drumMap", true);
                    for (const m of [message(0), [...reset], message(2)]) {
                        synth.systemExclusive(m);
                        expect(stateOf(synth, 2)).toEqual(drums);
                    }
                });
    });

    test("in XG set the bank MSB 127 and back to 0", () => {
        const synth = synthIn(XG_ON);
        synth.systemExclusive(useForRhythmPart(1, 1));
        expect(stateOf(synth, 1)).toMatchObject({ isDrum: true, bankMSB: 127 });
        synth.systemExclusive(useForRhythmPart(1, 0));
        expect(stateOf(synth, 1)).toMatchObject({ isDrum: false, bankMSB: 0 });
    });

    test("in XG keep a bank MSB of 120", () => {
        const synth = synthIn(XG_ON);
        select(synth, 1, 120, 0);
        synth.systemExclusive(partMode(1));
        expect(stateOf(synth, 1)).toMatchObject({ isDrum: true, bankMSB: 120 });
    });

    test("in XG can't make channel 10 melodic", () => {
        const synth = synthIn(XG_ON);
        const before = stateOf(synth, 9);
        // Channel 10 is part 0
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x10, 0x15, [0]));
        expect(stateOf(synth, 9)).toEqual(before);
        expect(before.isDrum).toBe(true);
    });

    test("in GM2 set the bank MSB 120, and 121 makes the channel melodic again", () => {
        const synth = synthIn(GM2_ON);
        synth.systemExclusive(useForRhythmPart(1, 1));
        expect(stateOf(synth, 1)).toMatchObject({ isDrum: true, bankMSB: 120 });
        expect(synth.midiChannels[1].patch.isGMGSDrum).toBe(false);
        select(synth, 1, 121, 0);
        expect(stateOf(synth, 1)).toMatchObject({
            isDrum: false,
            bankMSB: 121
        });
    });

    test("end with a reset", () => {
        const synth = synthIn(GS_RESET, bankOfPatches(MELODIC));
        synth.systemExclusive(useForRhythmPart(2, 1));
        synth.systemExclusive(GS_RESET);
        expect(stateOf(synth, 2).map).toBe(0);
        expect(synth.midiChannels[2].patch.isGMGSDrum).toBe(false);
    });
});

// Section 11.2.3
describe("a program without its own kit plays", () => {
    const kits = bankOfPatches([
        ...PATCHES,
        [127, 0, 40, false],
        [127, 0, 56, false],
        [120, 0, 58, false],
        [0, 0, 64, true],
        [0, 0, 60, true]
    ]);
    // Above 48 the kits of XG are other ones than those of GS and GM2
    for (const [name, system, program, expected] of [
        ["in GS the one of XG up to 48", GS_RESET, 40, "127:0:40"],
        ["in GS the first kit above it", GS_RESET, 56, "0:0:0 drums"],
        ["in GS the one of GM2", GS_RESET, 58, "120:0:58"],
        ["in GM2 the one of GS", GM2_ON, 60, "0:0:60 drums"],
        ["in XG the first kit and not the one of GS", XG_ON, 60, "127:0:0"]
    ] as const)
        test(name, () => {
            const synth = synthIn([...system], kits);
            synth.programChange(9, program);
            expect(stateOf(synth, 9).preset).toBe(expected);
        });
});

describe("a bank without drums", () => {
    const withoutDrums = bankOfPatches(MELODIC);

    test("makes channel 10 play its first preset", () => {
        const synth = synthIn(GS_RESET, withoutDrums);
        expect(stateOf(synth, 9)).toMatchObject({
            isDrum: false,
            preset: "0:0:0"
        });
    });

    test("does the same with the snapshot of a synthesizer that has drums", () => {
        const synth = synthIn(GS_RESET);
        synth.programChange(9, 1);
        const snapshot = synth.getSnapshot();
        synth.systemExclusive(GM_ON);
        synth.applySnapshot(snapshot);
        expect(stateOf(synth, 9)).toMatchObject({
            isDrum: true,
            preset: "0:0:1 drums"
        });

        const other = synthWith(withoutDrums);
        other.applySnapshot(snapshot);
        expect(stateOf(other, 9)).toMatchObject({
            isDrum: false,
            preset: "0:0:0"
        });
    });
});

describe("the tuning (RPN) of a drum channel", () => {
    const drums = makeBank(sineSample());
    drums.presets[0].isGMGSDrum = true;
    // In cents, the sample is 440 Hz at key 69
    function pitchAfter(system: number[], parameter: 1 | 2, value: number) {
        const synth = synthIn(system, drums);
        for (const [controller, data] of [
            [registeredParameterMSB, 0],
            [registeredParameterLSB, parameter],
            [dataEntryMSB, value],
            [dataEntryLSB, 0]
        ] as const)
            synth.controllerChange(9, controller, data);
        synth.noteOn(9, 69, 127);
        const left = new Float32Array(SAMPLE_RATE / 2);
        const right = new Float32Array(SAMPLE_RATE / 2);
        for (let i = 0; i + QUANTUM <= left.length; i += QUANTUM)
            synth.process(left, right, i, QUANTUM);
        return 1200 * Math.log2(frequency(left, 0.1, 0.4) / 440);
    }

    test("moves the pitch in XG with the coarse one", () => {
        expect(pitchAfter(XG_ON, 2, 66)).toBeNear(200, 1);
    });

    test("does nothing in XG with the fine one", () => {
        expect(pitchAfter(XG_ON, 1, 100)).toBeNear(0, 1);
    });

    test("does nothing in GM2", () => {
        expect(pitchAfter(GM2_ON, 2, 66)).toBeNear(0, 1);
    });
});

// Like a Sound Canvas. The voice would fade in 15 ms otherwise
test("the drums ignore mono mode, so the next note doesn't cut the last one", () => {
    const drums = makeBank(sineSample(), {
        [GeneratorTypes.releaseVolEnv]: 1200
    });
    drums.presets[0].isGMGSDrum = true;
    const synth = synthWith(drums);
    synth.controllerChange(9, monoModeOn, 1);
    expect(synth.midiChannels[9].midiParameters.polyMode).toBe(false);
    synth.noteOn(9, 49, 100);
    synth.noteOff(9, 49);
    synth.noteOn(9, 42, 100);
    renderFor(synth, 0.1);
    expect(voicesOf(synth, 49)).toHaveLength(1);
});
