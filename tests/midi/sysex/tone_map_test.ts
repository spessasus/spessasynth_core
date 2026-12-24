// Assertion tests for the GS TONE MAP-0 NUMBER (40 4x 01).
// It waits for the part's next program change like CC 32, which puts it in effect.
// Bank LSB 0 on a melodic GS or GM part then selects the map in effect, the patch keeps its own bank LSB.
// A MIDI reset keeps the map in effect and drops a received value no program change used.
// A reset from the API clears both (verified on 88emu).
import { afterEach, describe, expect, test, vi } from "vitest";
import {
    type AnalyzedMessage,
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIPatchTools,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";

SpessaLog.setLogLevel(false, false, false);

afterEach(() => {
    vi.restoreAllMocks();
});

const hex = (bytes: ArrayLike<number>) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");

const toneMap0 = (part: number, value: number) =>
    MIDIUtils.gs(0x40, 0x40 | part, 0x01, [value]);
const GS_RESET = [...MIDIUtils.reset(0, "gs").data];
const XG_RESET = [...MIDIUtils.reset(0, "xg").data];
const GM_ON = [0x7e, 0x7f, 0x09, 0x01, 0xf7];
// USE FOR RHYTHM PART of part 1 (channel 0): map 1, a drum part
const RHYTHM_PART_0 = MIDIUtils.gs(0x40, 0x11, 0x15, [1]);

// A bank with every melodic program the tests use at bank LSB 0 to 3, and GS kit 0 at LSB 0 and 1
function makeBank() {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    const add = (bankLSB: number, program: number, isGMGSDrum: boolean) => {
        const preset = new BasicPreset(bank);
        preset.name = `0:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(inst);
        bank.addPresets([preset]);
    };
    for (const program of [0, 3, 5, 7, 48])
        for (let lsb = 0; lsb < 4; lsb++) add(lsb, program, false);
    add(0, 0, true);
    add(1, 0, true);
    bank.flush();
    return bank;
}
const bank = makeBank();
const getPreset = (
    p: Parameters<typeof MIDIPatchTools.selectPatch>[1],
    s: Parameters<typeof MIDIPatchTools.selectPatch>[2],
    c10: boolean
) => MIDIPatchTools.selectPatch(bank.presets, p, s, c10);
const newSynth = () => {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    return synth;
};

// A message for the synthesizer and the tracker: a SysEx (without F0), a program change or a CC 32
type Step =
    | { syx: number[] }
    | { program: number; channel: number }
    | { bankLSB: number; channel: number };

const sysEx = (syx: number[]): Step => ({ syx });
const program = (value: number, channel = 0): Step => ({
    program: value,
    channel
});
const bankLSB = (value: number, channel = 0): Step => ({
    bankLSB: value,
    channel
});

/**
 * Plays the steps into a synthesizer and into the state tracker (as a file) and returns what both have for the channel:
 * the bank LSB of the preset it plays, whether that is a drum preset, its patch bank LSB and the received TONE MAP-0.
 */
function play(
    steps: Step[],
    channel = 0,
    prepare?: (synth: SpessaSynthProcessor) => void
) {
    const synth = newSynth();
    prepare?.(synth);
    const m = new MIDIBuilder({ name: "tone map", format: 1 });
    m.addTrack("A", 0);
    let tick = 0;
    for (const step of steps) {
        if ("syx" in step) {
            synth.systemExclusive(step.syx);
            m.addEvent(tick++, 1, MIDIMessageTypes.systemExclusive, step.syx);
        } else if ("program" in step) {
            synth.programChange(step.channel, step.program);
            m.programChange(tick++, 1, step.channel, step.program);
        } else {
            synth.controllerChange(
                step.channel,
                MIDIControllers.bankSelectLSB,
                step.bankLSB
            );
            m.controllerChange(
                tick++,
                1,
                step.channel,
                MIDIControllers.bankSelectLSB,
                step.bankLSB
            );
        }
    }
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const tracker = new MIDIStateTracker(midi, { getPreset });
    tracker.reset();
    midi.iterate((e, track) => {
        tracker.process(e, track);
    });
    const ch = synth.midiChannels[channel];
    const part = tracker.parts[channel];
    return {
        synth: {
            plays: ch.preset?.bankLSB,
            isDrum: ch.preset?.isGMGSDrum,
            patchLSB: ch.patch.bankLSB,
            toneMap0: ch.midiParameters.toneMap0
        },
        tracker: {
            plays: part.preset?.bankLSB,
            isDrum: part.preset?.isGMGSDrum,
            patchLSB: part.patch.bankLSB,
            toneMap0: part.toneMap0
        }
    };
}

/**
 * Checks what the synthesizer has for the channel after the steps, and that the tracker has the same.
 */
function checkMap(
    steps: Step[],
    expected: Partial<ReturnType<typeof play>["synth"]>,
    channel = 0
) {
    const { synth, tracker } = play(steps, channel);
    expect(synth).toMatchObject(expected);
    expect(tracker).toEqual(synth);
}

describe("the analyzer and the encoder", () => {
    for (const [name, syx, part, value] of [
        ["40 41 01 is part 1 (channel 0)", toneMap0(1, 1), 0, 1],
        ["40 40 01 is part 10 (channel 9)", toneMap0(0, 2), 9, 2],
        [
            "50 41 01 reaches the other port of the pair",
            MIDIUtils.gs(0x50, 0x41, 0x01, [3]),
            16,
            3
        ]
    ] as const) {
        test(name, () => {
            expect(MIDIUtils.analyzeSysEx(syx)).toMatchObject([
                {
                    type: "Channel MIDI Param",
                    parameter: "toneMap0",
                    part,
                    value
                }
            ]);
        });
    }

    test("it encodes back, for XG output too because XG has no TONE MAP-0 NUMBER", () => {
        const syx = toneMap0(1, 1);
        const [result] = MIDIUtils.analyzeSysEx(
            syx
        ) as AnalyzedMessage.Encodable[];
        for (const options of [{}, { preferredSystem: "xg" }] as const) {
            const encoded = MIDIUtils.fromAnalyzedMessage(result, options);
            expect(encoded.map((e) => hex(e.data))).toEqual([hex(syx)]);
        }
    });
});

describe("the synthesizer and the tracker", () => {
    test("TONE MAP-0 1 before a program change picks map 1, the patch keeps its bank LSB 0", () => {
        checkMap([sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(0)], {
            plays: 1,
            patchLSB: 0
        });
    });

    test("CC 32 = 2 before the program change wins", () => {
        checkMap(
            [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), bankLSB(2), program(0)],
            { plays: 2 }
        );
    });

    test("without a program change after it, it only waits", () => {
        checkMap([sysEx(GS_RESET), program(3), sysEx(toneMap0(1, 1))], {
            plays: 0,
            toneMap0: 1
        });
    });

    test("a second TONE MAP-0 waits too, the map in effect stays", () => {
        checkMap(
            [
                sysEx(GS_RESET),
                sysEx(toneMap0(1, 1)),
                program(5),
                sysEx(toneMap0(1, 2))
            ],
            { plays: 1, toneMap0: 2 }
        );
    });

    test("a second TONE MAP-0 acts at the next program change", () => {
        checkMap(
            [
                sysEx(GS_RESET),
                sysEx(toneMap0(1, 1)),
                program(5),
                sysEx(toneMap0(1, 2)),
                program(3)
            ],
            { plays: 2 }
        );
    });

    test("TONE MAP-0 0 goes back to the default map", () => {
        checkMap(
            [
                sysEx(GS_RESET),
                sysEx(toneMap0(1, 1)),
                program(5),
                sysEx(toneMap0(1, 0)),
                program(3)
            ],
            { plays: 0 }
        );
    });

    test("a GS reset keeps the map in effect, and its own program 0 already uses it", () => {
        const steps = [
            sysEx(GS_RESET),
            sysEx(toneMap0(1, 1)),
            program(5),
            sysEx(GS_RESET)
        ];
        checkMap(steps, { plays: 1 });
        checkMap([...steps, program(3)], { plays: 1 });
    });

    test("GM System On keeps the map in effect too", () => {
        const steps = [
            sysEx(GS_RESET),
            sysEx(toneMap0(1, 1)),
            program(5),
            sysEx(GM_ON)
        ];
        checkMap([...steps, program(3)], { plays: 1 });
        checkMap([...steps, sysEx(GS_RESET), program(3)], { plays: 1 });
    });

    // The hardware does the same
    for (const [name, reset] of [
        ["GS reset", GS_RESET],
        ["GM System On", GM_ON]
    ] as const) {
        test(`a ${name} drops a value that no program change used`, () => {
            checkMap(
                [
                    sysEx(GS_RESET),
                    sysEx(toneMap0(1, 1)),
                    sysEx(reset),
                    program(3)
                ],
                { plays: 0, toneMap0: 0 }
            );
        });
    }

    test("it works in GM mode", () => {
        checkMap([sysEx(GM_ON), sysEx(toneMap0(1, 1)), program(3)], {
            plays: 1
        });
    });

    test("it changes nothing in XG mode", () => {
        checkMap([sysEx(XG_RESET), sysEx(toneMap0(1, 1)), program(0)], {
            plays: 0
        });
    });

    test("it changes nothing for another part", () => {
        checkMap([sysEx(GS_RESET), sysEx(toneMap0(2, 1)), program(0)], {
            plays: 0
        });
    });

    test("a drum part ignores it", () => {
        checkMap(
            [sysEx(GS_RESET), sysEx(toneMap0(0, 1)), program(0, 9)],
            { plays: 0, isDrum: true },
            9
        );
    });

    test("a melodic part with map 1 in effect turned into a drum part keeps the kit of bank LSB 0", () => {
        checkMap(
            [
                sysEx(GS_RESET),
                sysEx(toneMap0(1, 1)),
                program(5),
                sysEx(RHYTHM_PART_0),
                program(0)
            ],
            { plays: 0, isDrum: true }
        );
    });

    // The GS reset plays program 0 on it while it is still melodic, then turns it to drums, which must not take the map
    test("part 10 made melodic with map 1 in effect plays the kit of bank LSB 0 after a GS reset", () => {
        checkMap(
            [
                sysEx(GS_RESET),
                sysEx(MIDIUtils.gs(0x40, 0x10, 0x15, [0])),
                sysEx(toneMap0(0, 1)),
                program(5, 9),
                sysEx(GS_RESET)
            ],
            { plays: 0, isDrum: true },
            9
        );
    });
});

// The tracker doesn't know the synthesizer's locks
test("a locked CC 32 keeps the part on its bank", () => {
    const { synth } = play(
        [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(0)],
        0,
        (s) =>
            s.midiChannels[0].lockController(
                MIDIControllers.bankSelectLSB,
                true
            )
    );
    expect(synth.plays).toBe(0);
});

// It starts like a new synthesizer
test("a reset from the API sets the tone map back to 0", () => {
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 1));
    synth.programChange(0, 0);
    synth.reset();
    synth.programChange(0, 0);
    expect(synth.midiChannels[0]).toMatchObject({
        midiParameters: { toneMap0: 0 },
        preset: { bankLSB: 0 }
    });
});

test("a snapshot keeps the map in effect, and the received value for the next program change", () => {
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.programChange(0, 0);
    synth.systemExclusive(toneMap0(1, 3));
    const other = newSynth();
    other.applySnapshot(synth.getSnapshot());
    const ch = other.midiChannels[0];
    expect(ch.preset?.bankLSB).toBe(2);
    other.programChange(0, 5);
    expect(ch).toMatchObject({
        midiParameters: { toneMap0: 3 },
        preset: { bankLSB: 3 },
        patch: { bankLSB: 0 }
    });
});

// Hosts put every parameter back to its default at "reset"
test("after a MIDI reset the host hears the kept value of part 0, and only that one", () => {
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.programChange(0, 0);
    const events = new Array<string>();
    synth.onEventCall = (e) => {
        if (e.type === "reset") events.push("reset");
        if (e.type === "channelParamChange" && e.data.parameter === "toneMap0")
            events.push(`${e.data.channel}:${String(e.data.value)}`);
    };
    synth.systemExclusive(GS_RESET);
    expect(events).toEqual(["reset", "0:2"]);
});

test("a seek ends like playback: the value keeps its place before the program change and survives the reset", () => {
    const m = new MIDIBuilder({ name: "tone map seek", format: 1 });
    m.addTrack("A", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 1));
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(2, 2));
    m.programChange(20, 1, 0, 5);
    m.programChange(20, 1, 1, 7);
    m.addEvent(30, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.programChange(40, 1, 1, 3);
    m.noteOn(400, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = newSynth();
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    const [ch0, ch1] = synth.midiChannels;
    // Before the reset, where the program change must come after the value
    seq.currentTime = midi.midiTicksToSeconds(25);
    expect(ch0).toMatchObject({
        preset: { bankLSB: 1 },
        patch: { program: 5 }
    });
    // Both parts keep their map over the reset, part 1 with its program change after it
    seq.currentTime = midi.midiTicksToSeconds(300);
    expect(ch0).toMatchObject({
        preset: { bankLSB: 1 },
        patch: { program: 0 }
    });
    expect(ch1).toMatchObject({
        preset: { bankLSB: 2 },
        patch: { program: 3 }
    });
});

test("the external seek sends the value before the program change, and the reset doesn't drop it", () => {
    const m = new MIDIBuilder({ name: "tone map external seek", format: 1 });
    m.addTrack("A", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 1));
    m.programChange(20, 1, 0, 5);
    m.addEvent(30, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.programChange(40, 1, 0, 3);
    m.noteOn(400, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    for (const [ticks, program] of [
        [25, 5],
        [300, 3]
    ]) {
        const ext = new SpessaSynthSequencer(newSynth());
        ext.externalMIDIPlayback = true;
        ext.skipToFirstNoteOn = false;
        const sent = new Array<number[]>();
        ext.onEventCall = (e) => {
            if (e.type === "midiMessage") sent.push([...e.data.message]);
        };
        ext.loadNewSongList([midi]);
        ext.pause();
        sent.length = 0;
        ext.currentTime = midi.midiTicksToSeconds(ticks);
        // The device: a synthesizer that gets what the seek sent
        const device = newSynth();
        for (const message of sent) device.processMessage(message);
        expect(device.midiChannels[0], `at tick ${ticks}`).toMatchObject({
            preset: { bankLSB: 1 },
            patch: { program }
        });
    }
});

describe("the editor", () => {
    const editorFile = () => {
        const m = new MIDIBuilder({ name: "tone map editor", format: 1 });
        m.addTrack("A", 0);
        m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
        m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 3));
        m.programChange(20, 1, 0, 5);
        m.noteOn(30, 1, 0, 60, 100);
        m.noteOff(100, 1, 0, 60);
        m.addEvent(110, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 2));
        m.programChange(120, 1, 0, 7);
        m.noteOn(130, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
        m.flush();
        return BasicMIDI.fromArrayBuffer(m.writeMIDI());
    };
    // What a synthesizer plays on channel 0 near the end of the file
    const presetAtEnd = (midi: BasicMIDI) => {
        const synth = newSynth();
        const seq = new SpessaSynthSequencer(synth);
        seq.skipToFirstNoteOn = false;
        seq.loadNewSongList([midi]);
        seq.pause();
        seq.currentTime = midi.midiTicksToSeconds(470);
        return synth.midiChannels[0].preset;
    };

    // The RMIDI writer and the preloading use them
    test("the used programs follow the map in effect", () => {
        const used = editorFile().getUsedProgramsAndKeys(bank);
        const names = [...used.keys()].map((p) => p.name);
        names.sort((a, b) => a.localeCompare(b));
        expect(names).toEqual(["0:2:7", "0:3:5"]);
    });

    test("a patch lock removes the part's TONE MAP-0 like its bank selects", () => {
        const midi = editorFile();
        midi.modify([
            {
                ticks: 0,
                change: {
                    channels: new Map([
                        [
                            0,
                            {
                                patch: {
                                    bankMSB: 0,
                                    bankLSB: 0,
                                    program: 48,
                                    isGMGSDrum: false
                                }
                            }
                        ]
                    ])
                }
            }
        ]);
        const messages = midi.tracks
            .flatMap((t) => t.events)
            .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
            .flatMap((e) => MIDIUtils.analyzeSysEx(e.data));
        expect(messages.length).toBeGreaterThan(0);
        expect(messages).not.toContainEqual(
            expect.objectContaining({ parameter: "toneMap0" })
        );
        expect(presetAtEnd(midi)).toMatchObject({ bankLSB: 0, program: 48 });
        const tracker = new MIDIStateTracker(midi, { getPreset });
        tracker.reset();
        midi.iterate((e, track) => {
            tracker.process(e, track);
        });
        expect(tracker.parts[0].preset).toMatchObject({
            bankLSB: 0,
            program: 48
        });
    });

    test("a TONE MAP-0 lock is refused", () => {
        expect(() => {
            editorFile().modify([
                {
                    ticks: 0,
                    change: {
                        channels: new Map([
                            [0, { midiParams: { toneMap0: 2 } }]
                        ])
                    }
                }
            ]);
        }).toThrow("TONE MAP-0");
    });

    test("applySnapshot skips a locked TONE MAP-0 with a warning", () => {
        const synth = newSynth();
        synth.systemExclusive(GS_RESET);
        synth.systemExclusive(toneMap0(1, 2));
        synth.midiChannels[0].lockMIDIParameter("toneMap0", true);
        const warn = vi
            .spyOn(SpessaLog.logFunctions, "warn")
            .mockImplementation(() => undefined);
        SpessaLog.setLogLevel(false, true, false);
        editorFile().applySnapshot(synth.getSnapshot());
        SpessaLog.setLogLevel(false, false, false);
        expect(warn.mock.calls.map(String)).toContainEqual(
            expect.stringContaining("TONE MAP-0")
        );
    });

    test("a preset lock from a snapshot locks the preset that the map in effect plays", () => {
        const synth = newSynth();
        synth.systemExclusive(GS_RESET);
        synth.systemExclusive(toneMap0(1, 3));
        synth.programChange(0, 48);
        synth.midiChannels[0].setSystemParameter("presetLock", true);
        const midi = editorFile();
        midi.applySnapshot(synth.getSnapshot());
        expect(presetAtEnd(midi)).toMatchObject({ bankLSB: 3, program: 48 });
    });
});
