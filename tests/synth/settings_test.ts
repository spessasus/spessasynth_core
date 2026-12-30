// Assertion tests for the settings of the synthesizer and of its channels (setSystemParameter), mostly by their sound.
// The locks for presets and drums are tested in preset_locks_test.ts and user_drum_sets_test.ts.
import { describe, expect, test } from "vitest";
import {
    type ChannelSystemParameter,
    DEFAULT_CHANNEL_SYSTEM_PARAMETERS,
    DEFAULT_GLOBAL_SYSTEM_PARAMETERS,
    GeneratorTypes,
    type GlobalSystemParameter,
    InterpolationTypes,
    MIDIControllers,
    MIDIUtils,
    snapshotToModification,
    type SpessaSynthProcessor
} from "../../src";
import { frequency, levelDb, maxDifference } from "../utils/measure_audio";
import { addNote, GM_ON, GS_RESET, midiFile, XG_ON } from "../utils/midi_file";
import {
    controllerValue,
    makeBank,
    note,
    render,
    renderLeft,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";
import { makeSequencer, playFor, renderFor } from "../utils/run_sequencer";

const {
    brightness,
    chorusDepth,
    dataEntryMSB,
    nonRegisteredParameterLSB,
    nonRegisteredParameterMSB,
    reverbDepth,
    variationDepth
} = MIDIControllers;

type Step = (synth: SpessaSynthProcessor) => void;

const synthSetting =
    <K extends keyof GlobalSystemParameter>(
        name: K,
        value: GlobalSystemParameter[K]
    ): Step =>
    (synth) => {
        synth.setSystemParameter(name, value);
    };
const channelSetting =
    <K extends keyof ChannelSystemParameter>(
        name: K,
        value: ChannelSystemParameter[K],
        channel = 0
    ): Step =>
    (synth) => {
        synth.midiChannels[channel].setSystemParameter(name, value);
    };
const nrpn =
    (lsb: number, value: number): Step =>
    (synth) => {
        synth.controllerChange(0, nonRegisteredParameterMSB, 1);
        synth.controllerChange(0, nonRegisteredParameterLSB, lsb);
        synth.controllerChange(0, dataEntryMSB, value);
    };

// 440 Hz at key 69
const sine = makeBank(sineSample());
const slowRelease = makeBank(sineSample(), {
    [GeneratorTypes.releaseVolEnv]: 0
});
const drums = makeBank(sineSample(), { [GeneratorTypes.releaseVolEnv]: 0 });
drums.presets[0].isGMGSDrum = true;

// A held note, the settings change after 0.2 seconds
const changeAfter = (...steps: Step[]) =>
    render(
        sine,
        [...note(0), ...steps.map((run) => ({ time: 0.2, run }))],
        0.5
    );
const before = (buffer: Float32Array) => levelDb(buffer, 0.05, 0.2);
const after = (buffer: Float32Array) => levelDb(buffer, 0.3, 0.5);

describe("a held note follows", () => {
    for (const [name, half, left] of [
        ["the synthesizer", synthSetting("gain", 0.5), synthSetting("pan", -1)],
        ["its channel", channelSetting("gain", 0.5), channelSetting("pan", -1)]
    ] as const) {
        test(`the gain of ${name}`, async () => {
            const sound = await changeAfter(half);
            expect(after(sound.left) - before(sound.left)).toBeNear(
                -6.02,
                0.05
            );
        });

        test(`the pan of ${name}, as loud as in the center`, async () => {
            const sound = await changeAfter(left);
            expect(after(sound.right)).toBeLessThan(-90);
            expect(after(sound.left) - before(sound.left)).toBeNear(3.01, 0.05);
        });
    }

    test.each([
        ["the synthesizer", synthSetting("fineTune", 100)],
        ["its channel", channelSetting("fineTune", 100)]
    ])("the tuning of %s", async (_, tune) => {
        const { left } = await changeAfter(tune);
        expect(frequency(left, 0.05, 0.2)).toBeNear(440, 0.5);
        expect(frequency(left, 0.3, 0.5)).toBeNear(466.16, 0.5);
    });

    test("the gains, pans and tunings of both together", async () => {
        const { left, right } = await changeAfter(
            synthSetting("gain", 0.5),
            channelSetting("gain", 0.5),
            synthSetting("pan", 0.5),
            channelSetting("pan", 0.5),
            synthSetting("fineTune", 50),
            channelSetting("fineTune", 50)
        );
        expect(after(left)).toBeLessThan(-90);
        expect(after(right) - before(right)).toBeNear(3.01 - 12.04, 0.05);
        expect(frequency(right, 0.3, 0.5)).toBeNear(466.16, 0.5);
    });
});

describe("the key shift", () => {
    test.each([
        ["the synthesizer", [synthSetting("keyShift", 12)]],
        ["a channel", [channelSetting("keyShift", 12)]],
        [
            "both together",
            [synthSetting("keyShift", 5), channelSetting("keyShift", 7)]
        ]
    ])("of %s ends held notes and moves new ones", async (_, steps) => {
        const left = await renderLeft(
            sine,
            [
                ...note(0),
                ...steps.map((run) => ({ time: 0.1, run })),
                ...note(0.3)
            ],
            0.5
        );
        expect(levelDb(left, 0.2, 0.3)).toBe(-Infinity);
        expect(frequency(left, 0.35, 0.5)).toBeNear(880, 0.5);
    });
});

describe("a drum channel", () => {
    // 440 Hz without any change
    test.each([
        ["ignores the key shift of the synthesizer", "keyShift", 440, 880, 12],
        ["ignores the tuning of the synthesizer", "fineTune", 440, 466.16, 100]
    ] as const)(
        "%s, but not its own",
        async (_, setting, fromSynth, fromChannel, value) => {
            const play = async (step: Step) => {
                const left = await renderLeft(
                    drums,
                    [
                        { time: 0, run: step },
                        {
                            time: 0,
                            run: (synth) => {
                                synth.noteOn(9, 69, 127);
                            }
                        }
                    ],
                    0.3
                );
                return frequency(left, 0.1, 0.3);
            };
            expect(await play(synthSetting(setting, value))).toBeNear(
                fromSynth,
                0.5
            );
            expect(await play(channelSetting(setting, value, 9))).toBeNear(
                fromChannel,
                0.5
            );
        }
    );
});

test("a muted channel ends its notes and plays no new ones", async () => {
    const synth = synthWith(sine);
    await synth.ready;
    synth.noteOn(0, 60, 100);
    synth.noteOn(1, 60, 100);
    renderFor(synth, 0.1);
    channelSetting("isMuted", true)(synth);
    synth.noteOn(0, 64, 100);
    renderFor(synth, 0.1);
    const playing = () =>
        new Set(synth.voices.filter((v) => v.isActive).map((v) => v.channel));
    expect(playing()).toEqual(new Set([1]));
    channelSetting("isMuted", false)(synth);
    synth.noteOn(0, 67, 100);
    renderFor(synth, 0.1);
    expect(playing()).toEqual(new Set([0, 1]));
});

describe("a channel can have its own value", () => {
    // Null follows the synthesizer
    const cases = [
        [false, null, false],
        [true, null, true],
        [true, false, false],
        [false, true, true]
    ] as const;

    test.each(cases)(
        "of the lock for part NRPNs (synthesizer %s, channel %s)",
        (forAll, own, locked) => {
            const synth = synthWith(sine);
            synthSetting("nrpnParamLock", forAll)(synth);
            channelSetting("nrpnParamLock", own)(synth);
            // TVF CUTOFF, the same as CC 74
            nrpn(0x20, 100)(synth);
            expect(controllerValue(synth, 0, brightness)).toBe(
                locked ? 64 : 100
            );
        }
    );

    test.each(cases)(
        "of the monophonic retrigger (synthesizer %s, channel %s)",
        async (forAll, own, retriggers) => {
            const synth = synthWith(slowRelease);
            await synth.ready;
            synthSetting("monophonicRetrigger", forAll)(synth);
            channelSetting("monophonicRetrigger", own)(synth);
            synth.noteOn(0, 60, 100);
            renderFor(synth, 0.1);
            synth.noteOn(0, 60, 100);
            // Ending the first one takes up to 0.2 seconds
            renderFor(synth, 0.3);
            expect(voicesOf(synth, 60)).toHaveLength(retriggers ? 1 : 2);
        }
    );

    test("of the interpolation", async () => {
        const { hermite, nearestNeighbor } = InterpolationTypes;
        // Between two points of the sample the types differ
        const play = (...steps: Step[]) =>
            renderLeft(
                sine,
                [
                    ...steps.map((run) => ({ time: 0, run })),
                    ...note(0, 0.2, 74)
                ],
                0.3
            );
        const normal = await play();
        const nearest = await play(
            synthSetting("interpolationType", nearestNeighbor)
        );
        expect(maxDifference(normal, nearest)).toBeGreaterThan(0.001);
        const own = channelSetting("interpolationType", nearestNeighbor);
        expect(await play(own)).toEqual(nearest);
        const back = channelSetting("interpolationType", hermite);
        expect(
            await play(synthSetting("interpolationType", nearestNeighbor), back)
        ).toEqual(normal);
    });
});

describe("the black MIDI mode", () => {
    const black = synthSetting("blackMIDIMode", true);

    test("ends a released note at once, but not a drum", async () => {
        const play = (channel: number, ...steps: Step[]) =>
            renderLeft(
                channel === 9 ? drums : slowRelease,
                [
                    ...steps.map((run) => ({ time: 0, run })),
                    {
                        time: 0,
                        run: (synth) => {
                            synth.noteOn(channel, 69, 127);
                        }
                    },
                    {
                        time: 0.1,
                        run: (synth) => {
                            synth.noteOff(channel, 69);
                        }
                    }
                ],
                0.4
            );
        const normal = await play(0);
        expect(levelDb(normal, 0.3, 0.4)).toBeGreaterThan(-60);
        const melodic = await play(0, black);
        expect(levelDb(melodic, 0.3, 0.4)).toBe(-Infinity);
        expect(await play(9, black)).toEqual(await play(9));
    });

    test("leaves out very quiet notes", () => {
        const synth = synthWith(sine);
        black(synth);
        synth.noteOn(0, 60, 9);
        synth.noteOn(0, 62, 10);
        expect(voicesOf(synth, 60)).toHaveLength(0);
        expect(voicesOf(synth, 62)).toHaveLength(1);
    });

    test("leaves out velocities below 40 with more than 200 voices", async () => {
        const synth = synthWith(sine);
        await synth.ready;
        black(synth);
        for (let key = 0; key < 100; key++) {
            synth.noteOn(1, key, 100);
            synth.noteOn(2, key, 100);
        }
        const quiet = (key: number) => {
            renderFor(synth, 0.01);
            synth.noteOn(0, key, 39);
            synth.noteOn(0, key + 1, 40);
            return synth.voices
                .filter((v) => v.isActive && v.channel === 0)
                .map((v) => v.midiNote);
        };
        expect(quiet(60)).toEqual([60, 61]);
        expect(quiet(70)).toEqual([60, 61, 71]);
    });
});

describe("the voice limit", () => {
    // How many voices sound after new notes
    const count = (synth: SpessaSynthProcessor, ...keys: number[]) => {
        for (const key of keys) synth.noteOn(0, key, 100);
        renderFor(synth, 0.05);
        return synth.voiceCount;
    };

    test("can go down and up while notes sound", async () => {
        const synth = synthWith(sine);
        await synth.ready;
        expect(count(synth, 60, 62, 64, 65)).toBe(4);
        synthSetting("voiceCap", 2)(synth);
        expect(count(synth)).toBe(2);
        expect(count(synth, 67)).toBe(2);
        synthSetting("voiceCap", 3)(synth);
        expect(count(synth, 69, 71)).toBe(3);
    });

    test("can go down before autoAllocateVoices is on", () => {
        const synth = synthWith(sine);
        synthSetting("voiceCap", 2)(synth);
        synthSetting("autoAllocateVoices", true)(synth);
        expect(count(synth, 60, 62, 64, 65)).toBe(4);
    });

    // The keys that sound after both groups of notes, with room for four. A negative key ends its note
    const soundingAfter = (first: number[], second: number[]) => {
        const synth = synthWith(slowRelease);
        synthSetting("voiceCap", 4)(synth);
        for (const keys of [first, second]) {
            for (const key of keys)
                if (key < 0) synth.noteOff(0, -key);
                else synth.noteOn(0, key, 100);
            renderFor(synth, 0.05);
        }
        const active = synth.voices.filter((v) => v.isActive);
        return new Set(active.map((v) => v.midiNote));
    };

    test("leaves a new chord whole", () => {
        const chord = [72, 76, 79, 84];
        expect(soundingAfter([60, 62], chord)).toEqual(new Set(chord));
    });

    // Each key has a layer that starts at once and one that starts 0.1 seconds later
    test.each([
        ["of a new chord", [], [72, 76]],
        ["of a note that came just before", [72], [76]]
    ])("leaves the later layers %s", (_, first, second) => {
        const synth = synthWith(
            makeBank(sineSample(), {}, (zone) => {
                zone.parentInstrument
                    .createZone(zone.sample)
                    .setGenerator(
                        GeneratorTypes.delayVoice,
                        Math.round(1200 * Math.log2(0.1))
                    );
            })
        );
        synthSetting("voiceCap", 5)(synth);
        count(synth, 36, 40);
        renderFor(synth, 0.1);
        count(synth, ...first);
        count(synth, ...second);
        renderFor(synth, 0.1);
        expect(voicesOf(synth, 72)).toHaveLength(2);
        expect(voicesOf(synth, 76)).toHaveLength(2);
    });

    test("takes the notes that end at the same moment first", () => {
        const sounding = soundingAfter([60, 62, 64, 65], [-65, 72, -64, 76]);
        expect(sounding).toEqual(new Set([60, 62, 72, 76]));
    });

    const { voiceCap } = DEFAULT_GLOBAL_SYSTEM_PARAMETERS;

    test.each([
        [
            "can be higher than at the start",
            synthSetting("voiceCap", voiceCap + 10)
        ],
        [
            "grows with autoAllocateVoices",
            synthSetting("autoAllocateVoices", true)
        ]
    ])("%s", async (_, step) => {
        const synth = synthWith(sine);
        await synth.ready;
        step(synth);
        for (let i = 0; i < voiceCap + 10; i++)
            synth.noteOn(i >> 7, i & 0x7f, 100);
        expect(count(synth)).toBe(voiceCap + 10);
        expect(synth.systemParameters.voiceCap).toBe(voiceCap + 10);
    });
});

describe("the effects", () => {
    const VARIATION_IN_SYSTEM_MODE = MIDIUtils.xg(0x02, 0x01, 0x5a, [1]);
    // The default type, a distortion
    const INSERTION_ON_PART_1 = MIDIUtils.xg(0x03, 0x00, 0x0c, [0]);
    // A short note that is only sent to one effect
    const play = (messages: number[][], send: number, ...steps: Step[]) =>
        renderLeft(
            sine,
            [
                {
                    time: 0,
                    run: (synth) => {
                        for (const message of messages)
                            synth.systemExclusive(message);
                        for (const cc of [
                            reverbDepth,
                            chorusDepth,
                            variationDepth
                        ])
                            synth.controllerChange(
                                0,
                                cc,
                                cc === send ? 127 : 0
                            );
                        for (const step of steps) step(synth);
                    }
                },
                ...note(0.01, 0.2)
            ],
            1,
            true
        );

    test.each([
        ["GS reverb", "reverbGain", reverbDepth, [GS_RESET]],
        ["GS chorus", "chorusGain", chorusDepth, [GS_RESET]],
        ["GS delay", "gsDelayGain", variationDepth, [GS_RESET]],
        ["XG reverb", "reverbGain", reverbDepth, [XG_ON]],
        ["XG chorus", "chorusGain", chorusDepth, [XG_ON]],
        [
            "XG variation",
            "xgVariationGain",
            variationDepth,
            [XG_ON, VARIATION_IN_SYSTEM_MODE]
        ],
        [
            "XG reverb of a part with an insertion effect",
            "reverbGain",
            reverbDepth,
            [XG_ON, INSERTION_ON_PART_1]
        ],
        [
            "XG chorus of a part with an insertion effect",
            "chorusGain",
            chorusDepth,
            [XG_ON, INSERTION_ON_PART_1]
        ]
    ] as const)("the %s follows %s", async (_, setting, send, messages) => {
        const at = (gain: number) =>
            play([...messages], send, synthSetting(setting, gain));
        const dry = await at(0);
        // Nothing but the effect
        const wetAt = async (gain: number) => {
            const sound = await at(gain);
            return sound.map((v, i) => v - dry[i]);
        };
        const full = await wetAt(1);
        expect(levelDb(full, 0, 1)).toBeGreaterThan(-60);
        const half = await wetAt(0.5);
        const doubled = half.map((v) => 2 * v);
        expect(maxDifference(doubled, full)).toBeLessThan(1e-5);
    });

    test("can be turned off", async () => {
        const on = await play([GS_RESET], reverbDepth);
        expect(levelDb(on, 0.4, 1)).toBeGreaterThan(-60);
        const off = await play(
            [GS_RESET],
            reverbDepth,
            synthSetting("effectsEnabled", false)
        );
        expect(levelDb(off, 0.4, 1)).toBe(-Infinity);
    });

    test.each([
        [
            "gsReverbLock",
            "gsReverbProcessor",
            GS_RESET,
            MIDIUtils.gs(0x40, 0x01, 0x30, [0])
        ],
        [
            "gsChorusLock",
            "gsChorusProcessor",
            GS_RESET,
            MIDIUtils.gs(0x40, 0x01, 0x38, [0])
        ],
        [
            "gsDelayLock",
            "gsDelayProcessor",
            GS_RESET,
            MIDIUtils.gs(0x40, 0x01, 0x50, [5])
        ],
        [
            "gsEqualizerLock",
            "gsEqualizerProcessor",
            GS_RESET,
            MIDIUtils.gs(0x40, 0x02, 0x01, [0x50])
        ],
        [
            "gsInsertionLock",
            "gsInsertionBlock",
            GS_RESET,
            MIDIUtils.gs(0x40, 0x03, 0x00, [0x01, 0x10])
        ],
        [
            "xgReverbLock",
            "xgReverbBlock",
            XG_ON,
            MIDIUtils.xg(0x02, 0x01, 0x00, [0x03, 0x00])
        ],
        [
            "xgChorusLock",
            "xgChorusBlock",
            XG_ON,
            MIDIUtils.xg(0x02, 0x01, 0x20, [0x42, 0x00])
        ],
        [
            "xgVariationLock",
            "xgVariationBlock",
            XG_ON,
            MIDIUtils.xg(0x02, 0x01, 0x40, [0x48, 0x00])
        ],
        [
            "xgInsertionLock",
            "xgInsertionBlocks",
            XG_ON,
            MIDIUtils.xg(0x03, 0x00, 0x00, [0x43, 0x00])
        ]
    ] as const)("%s keeps messages out", (lock, effect, system, message) => {
        const synth = synthWith(sine, true);
        synth.systemExclusive([...system]);
        const stateAfter = (locked: boolean) => {
            synthSetting(lock, locked)(synth);
            synth.systemExclusive([...message]);
            return synth.getSnapshot()[effect];
        };
        const start = synth.getSnapshot()[effect];
        expect(stateAfter(true)).toEqual(start);
        expect(stateAfter(false)).not.toEqual(start);
    });
});

// The effect needs an XG reset to be heard, but the synthesizer plays the song in GS with it too
describe("a locked XG effect alone leaves the exported song in GS", () => {
    for (const [name, resets] of [
        ["a GM song", [GM_ON]],
        ["a song without a reset", []]
    ] as const)
        for (const lock of [
            "xgReverbLock",
            "xgChorusLock",
            "xgVariationLock",
            "xgInsertionLock"
        ] as const)
            test(`${name}, ${lock}`, () => {
                const song = midiFile([0], (m) => {
                    for (const syx of resets) m.systemExclusive(0, 1, syx);
                    addNote(m, 480, 960, 1, 0);
                });
                const synth = synthWith(sine);
                synthSetting(lock, true)(synth);
                song.modify([snapshotToModification(synth.getSnapshot())]);
                const seq = makeSequencer(song);
                seq.play();
                playFor(seq, 0.6);
                expect(seq.synth.midiParameters.system).toBe("gs");
            });
});

describe("the custom vibrato", () => {
    const vibratoOf = (synth: SpessaSynthProcessor) => ({
        ...synth.midiChannels[0].customVibrato
    });
    const OFF = { rate: 0, depth: 0, delay: 0 };

    test("starts with an NRPN and ends with a reset", () => {
        const synth = synthWith(sine);
        synthSetting("customVibrato", true)(synth);
        nrpn(0x09, 100)(synth);
        // The rate and the delay get their defaults
        expect(vibratoOf(synth)).toEqual({ rate: 8, depth: 50, delay: 0.6 });
        nrpn(0x08, 32)(synth);
        expect(vibratoOf(synth)).toEqual({ rate: 4, depth: 50, delay: 0.6 });
        synth.systemExclusive(GS_RESET);
        expect(vibratoOf(synth)).toEqual(OFF);
    });

    test("doesn't start with the value 64 or the lock for part NRPNs", () => {
        const synth = synthWith(sine);
        synthSetting("customVibrato", true)(synth);
        for (const lsb of [0x08, 0x09, 0x0a]) nrpn(lsb, 64)(synth);
        expect(vibratoOf(synth)).toEqual(OFF);
        synthSetting("nrpnParamLock", true)(synth);
        for (const lsb of [0x08, 0x09, 0x0a]) nrpn(lsb, 100)(synth);
        expect(vibratoOf(synth)).toEqual(OFF);
    });
});

test("a snapshot keeps every setting", () => {
    // None of them is the default
    const global: GlobalSystemParameter = {
        effectsEnabled: false,
        eventsEnabled: false,
        voiceCap: 20,
        autoAllocateVoices: true,
        reverbGain: 0.1,
        gsReverbLock: true,
        xgReverbLock: true,
        chorusGain: 0.2,
        gsChorusLock: true,
        xgChorusLock: true,
        gsDelayGain: 0.3,
        gsDelayLock: true,
        gsEqualizerLock: true,
        xgVariationGain: 0.4,
        xgVariationLock: true,
        gsInsertionLock: true,
        xgInsertionLock: true,
        drumLock: true,
        userDrumLock: true,
        blackMIDIMode: true,
        deviceID: 5,
        pitchBasedKeyShift: true,
        gain: 0.5,
        pan: 0.6,
        keyShift: 7,
        fineTune: 8,
        interpolationType: InterpolationTypes.linear,
        nrpnParamLock: true,
        monophonicRetrigger: true,
        customVibrato: true
    };
    const own: ChannelSystemParameter = {
        presetLock: true,
        isMuted: true,
        gain: 0.5,
        pan: 0.6,
        keyShift: 7,
        fineTune: 8,
        interpolationType: InterpolationTypes.linear,
        nrpnParamLock: false,
        monophonicRetrigger: false
    };
    const sameAs = (defaults: object, settings: object) =>
        Object.entries(defaults).filter(
            ([name, value]) => settings[name as never] === value
        );
    expect(sameAs(DEFAULT_GLOBAL_SYSTEM_PARAMETERS, global)).toEqual([]);
    expect(sameAs(DEFAULT_CHANNEL_SYSTEM_PARAMETERS, own)).toEqual([]);

    const synth = synthWith(sine);
    for (const [name, value] of Object.entries(global))
        synth.setSystemParameter(name as never, value as never);
    for (const [name, value] of Object.entries(own))
        synth.midiChannels[3].setSystemParameter(name as never, value as never);
    const copy = synthWith(sine);
    // It goes through postMessage in the browser
    copy.applySnapshot(structuredClone(synth.getSnapshot()));
    expect(copy.systemParameters).toEqual(global);
    expect(copy.midiChannels[3].systemParameters).toEqual(own);
    expect(copy.midiChannels[4].systemParameters).toEqual(
        DEFAULT_CHANNEL_SYSTEM_PARAMETERS
    );
});
