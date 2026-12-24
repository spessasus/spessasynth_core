// Assertion tests for seeking with the synthesizer, which has to end up like playback of the song up to there.
import { describe, expect, test } from "vitest";
import {
    type MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SpessaLog
} from "../../src";
import { bankOfPatches } from "../utils/bank_of_patches";
import { addMarker, addNote, GS_RESET, midiFile } from "../utils/midi_file";
import {
    controllerOf,
    makeExternalSequencer,
    makeSequencer,
    playAndSeek,
    playFor,
    RESET_MESSAGES,
    STOP_MESSAGES
} from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

const { mainVolume, pan, portamentoControl, portamentoOnOff, sustainPedal } =
    MIDIControllers;

// A song with a note at the end, from tick 480 to 960
const songWith = (build: (m: MIDIBuilder) => void) =>
    midiFile([0], (m) => {
        build(m);
        addNote(m, 480, 960, 1, 0);
    });

describe("a seek ends up like playback", () => {
    // Part 15 receives channel 2 and gets its own pan. Testcase: GEORGY.MID
    test("when a part System Exclusive is for a part on another channel", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x1f, 0x02, [2]));
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x13, 0x1c, [70]));
            m.systemExclusive(20, 1, MIDIUtils.gs(0x40, 0x1f, 0x1c, [100]));
        });
        for (const [how, seq] of playAndSeek(midi)) {
            expect(controllerOf(seq, 2, pan), how).toBe(70);
            expect(controllerOf(seq, 15, pan), how).toBe(100);
        }
    });

    test("when a part starts to receive a channel after its controllers", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 2, pan, 30);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x1f, 0x02, [2]));
        });
        for (const [how, seq] of playAndSeek(midi)) {
            expect(controllerOf(seq, 2, pan), how).toBe(30);
            expect(controllerOf(seq, 15, pan), how).toBe(64);
        }
    });

    test("when a part doesn't receive a controller, because its Rx is off for a while", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x15, 0x1c, [20]));
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x15, 0x02, [0x10]));
            m.controllerChange(20, 1, 4, pan, 100);
            m.systemExclusive(30, 1, MIDIUtils.gs(0x40, 0x15, 0x02, [4]));
        });
        for (const [how, seq] of playAndSeek(midi))
            expect(controllerOf(seq, 4, pan), how).toBe(20);
    });

    // Part 2 receives channel 1. Its bend range is set to 12, then to 2 with an RPN on that channel
    test("when a part gets a value from its own message and then from a channel", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [1]));
            m.systemExclusive(20, 1, MIDIUtils.gs(0x40, 0x23, 0x10, [76]));
            m.registeredParameter(30, 1, 1, 0, 2 << 7);
        });
        for (const [how, seq] of playAndSeek(midi)) {
            const { midiParameters } = seq.synth.midiChannels[2];
            expect(midiParameters.pitchWheelRange, how).toBe(2);
        }
    });

    test("when a reset comes after a controller", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 4, mainVolume, 30);
            m.systemExclusive(10, 1, GS_RESET);
        });
        for (const [how, seq] of playAndSeek(midi))
            expect(controllerOf(seq, 4, mainVolume), how).toBe(100);
    });

    test("when the synthesizer ignores a reset, because its data isn't 00", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 1, mainVolume, 30);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [1]));
        });
        for (const [how, seq] of playAndSeek(midi))
            expect(controllerOf(seq, 1, mainVolume), how).toBe(30);
    });

    // The seek follows the song with a tracker that accepts every device ID
    test("when the synthesizer ignores a reset, because it is for another device ID", () => {
        const reset = MIDIUtils.gs(0x40, 0x00, 0x7f, [0], 0x11);
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, mainVolume, 40);
            m.systemExclusive(10, 1, reset);
        });
        const seq = makeSequencer(midi);
        seq.synth.setSystemParameter("deviceID", 0x10);
        seq.currentTime = midi.duration;
        expect(controllerOf(seq, 0, mainVolume)).toBe(40);
    });

    // A reset leaves CC 84 as it is
    test("when it goes back to a CC 84 from before a reset", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, portamentoControl, 60);
            m.systemExclusive(10, 1, GS_RESET);
            m.controllerChange(960, 1, 0, portamentoControl, 72);
            addNote(m, 2880, 3360, 1, 0);
        });
        const seq = makeSequencer(midi);
        seq.currentTime = 1.5;
        expect(controllerOf(seq, 0, portamentoControl)).toBe(72);
        seq.currentTime = 0.5;
        expect(controllerOf(seq, 0, portamentoControl)).toBe(60);
    });
});

// Part 0 has Rx OFF and part 2 receives its channel, so the portamento starts from the note there
test("a seek keeps the last note only for the parts that receive it", () => {
    const midi = songWith((m) => {
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0]));
        m.controllerChange(10, 1, 0, portamentoOnOff, 127);
    });
    const seq = makeSequencer(midi);
    seq.currentTime = 0.8;
    const lastNotes = (
        seq.synth.midiChannels as unknown as { lastPortamentoNote: number }[]
    ).map((part) => part.lastPortamentoNote);
    expect(lastNotes.slice(0, 4)).toEqual([-1, -1, 60, -1]);
});

// A listener that follows the events in order has to end with the values of the synthesizer
test("a seek reports a controller before the reset after it", () => {
    const midi = songWith((m) => {
        m.controllerChange(0, 1, 0, pan, 0);
        m.systemExclusive(10, 1, GS_RESET);
    });
    const seq = makeSequencer(midi);
    const events = new Array<string>();
    seq.synth.onEventCall = (e) => {
        if (e.type === "reset") events.push("reset");
        else if (e.type === "controllerChange" && e.data.controller === pan)
            events.push(`pan of ${e.data.channel}: ${e.data.value}`);
    };
    seq.currentTime = midi.duration;
    // The seek itself starts with a reset
    expect(events).toEqual(["reset", "pan of 0: 0", "reset"]);
    expect(controllerOf(seq, 0, pan)).toBe(64);
});

test("play after a seek into a note doesn't start that note", () => {
    const midi = midiFile([0], (m) => {
        addNote(m, 20, 1900, 1, 1);
        addNote(m, 1910, 1920, 1, 0, 62);
    });
    const seq = makeSequencer(midi);
    seq.synth.soundBankManager.addSoundBank(
        bankOfPatches([[0, 0, 0, false]]),
        "main"
    );
    const notes = new Array<number>();
    seq.synth.onEventCall = (e) => {
        if (e.type === "noteOn") notes.push(e.data.midiNote);
    };
    seq.currentTime = midi.midiTicksToSeconds(500);
    seq.play();
    playFor(seq, 2);
    expect(notes).toEqual([62]);
});

// Every event of the last tick plays, and nothing after it
describe("a seek to the end", () => {
    for (const [name, build, volume, sentByBuild] of [
        ["after the last event of a channel", undefined, 127, []],
        [
            "that a loop end marker sets",
            (m) => {
                m.systemExclusive(
                    1100,
                    1,
                    MIDIUtils.gs(0x40, 0x00, 0x04, [64])
                );
                addMarker(m, 1200, 1, "loopEnd");
            },
            64,
            ["gs 40 00 04 40"]
        ]
    ] satisfies [
        string,
        ((m: MIDIBuilder) => void) | undefined,
        number,
        string[]
    ][])
        describe(name, () => {
            const midi = midiFile([0], (m) => {
                m.controllerChange(0, 1, 0, sustainPedal, 127);
                addNote(m, 10, 900, 1, 0);
                m.controllerChange(960, 1, 1, mainVolume, 50);
                m.controllerChange(960, 1, 2, mainVolume, 60);
                build?.(m);
                m.systemExclusive(
                    1300,
                    1,
                    MIDIUtils.gs(0x40, 0x00, 0x04, [20])
                );
            });

            test("ends up like playback", () => {
                for (const [how, seq] of playAndSeek(midi)) {
                    const master = seq.synth.midiParameters.volume;
                    expect(controllerOf(seq, 1, mainVolume), how).toBe(50);
                    expect(controllerOf(seq, 2, mainVolume), how).toBe(60);
                    // The sequencer releases it when it stops
                    expect(controllerOf(seq, 0, sustainPedal), how).toBe(0);
                    expect(master, how).toBe(volume / 127);
                }
            });

            test("releases the pedal of an external device last", () => {
                const { seq, sent } = makeExternalSequencer(midi);
                sent.length = 0;
                seq.currentTime = midi.duration;
                expect(sent).toEqual([
                    ...RESET_MESSAGES,
                    "cc64 ch0=127",
                    "cc7 ch1=50",
                    "cc7 ch2=60",
                    ...sentByBuild,
                    ...STOP_MESSAGES
                ]);
            });

            test("makes play start over", () => {
                const seq = makeSequencer(midi);
                seq.currentTime = midi.duration;
                seq.play();
                expect(seq.currentTime).toBe(0);
            });
        });
});
