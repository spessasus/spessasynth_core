// Assertion tests for the messages a seek sends to an external device.
// It sends the last value of each controller and parameter and everything else in file order, without the notes.
import { describe, expect, test } from "vitest";
import {
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog
} from "../../src";
import { addNote, GM_ON, GS_RESET, midiFile, XG_ON } from "../utils/midi_file";
import { makeExternalSequencer, RESET_MESSAGES } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

// A song with a note on channel 0 of track 1, from tick 480 to 960
const songWith = (build?: (m: MIDIBuilder) => void, ports = [0]) =>
    midiFile(ports, (m) => {
        addNote(m, 480, 960, 1, 0);
        build?.(m);
    });

// What a seek sends after the reset. By default it goes into the note of the song
function sentBySeek(midi: ReturnType<typeof songWith>, ticks = 900) {
    const { seq, sent } = makeExternalSequencer(midi);
    sent.length = 0;
    seq.currentTime = midi.midiTicksToSeconds(ticks);
    return sent.slice(RESET_MESSAGES.length);
}

test("a seek starts with the pedals up, no notes and a reset", () => {
    const midi = songWith();
    const { seq, sent } = makeExternalSequencer(midi);
    sent.length = 0;
    seq.currentTime = midi.midiTicksToSeconds(900);
    expect(sent).toEqual(RESET_MESSAGES);
});

describe("a controller", () => {
    test("is sent once, however many times it changes", () => {
        const midi = songWith((m) => {
            for (let i = 0; i < 2000; i++)
                m.controllerChange(
                    0,
                    1,
                    0,
                    MIDIControllers.mainVolume,
                    i % 128
                );
        });
        expect(sentBySeek(midi)).toEqual(["cc7 ch0=79"]);
    });

    // Part 1 receives channel 0 only after the volume, so it must not get it
    test("goes out before a part starts to receive its channel", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
        });
        expect(sentBySeek(midi)).toEqual(["cc7 ch0=50", "gs 40 12 02 00"]);
    });

    test("isn't sent when a reset follows it", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
            m.systemExclusive(10, 1, GS_RESET);
            m.controllerChange(20, 1, 0, MIDIControllers.pan, 20);
        });
        expect(sentBySeek(midi)).toEqual(["GS reset", "cc10 ch0=20"]);
    });

    test("isn't sent when Reset All Controllers follows it", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.modulationWheel, 100);
            m.pitchWheel(0, 1, 0, 1000);
            m.controllerChange(
                10,
                1,
                0,
                MIDIControllers.resetAllControllers,
                0
            );
        });
        expect(sentBySeek(midi)).toEqual(["cc121 ch0=0"]);
    });

    // It belongs to the next note
    test("isn't sent when it is the High Resolution Velocity Prefix", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.undefinedCC88, 5);
        });
        expect(sentBySeek(midi)).toEqual([]);
    });

    // GS Rx. Volume OFF for part 1, which the analyzer doesn't know
    test("goes out before an unknown System Exclusive, which may change what the controller does", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 1, MIDIControllers.mainVolume, 40);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x0c, [0]));
        });
        expect(sentBySeek(midi)).toEqual(["cc7 ch1=40", "gs 40 12 0c 00"]);
    });

    // XG Rcv VOLUME OFF, the synthesizer ignores it but the device may apply it
    test("goes out before a System Exclusive that only the device follows", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.controllerChange(0, 1, 3, MIDIControllers.mainVolume, 40);
            m.systemExclusive(100, 1, MIDIUtils.xg(0x08, 0x03, 0x39, [0]));
        });
        expect(sentBySeek(midi)).toEqual([
            "XG on",
            "cc7 ch3=40",
            "xg 08 03 39 00"
        ]);
    });
});

// The last write has to stay the last one, whichever form it has
describe("a value written in two forms", () => {
    test("goes out in the order of the file, first the controller", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
        });
        expect(sentBySeek(midi)).toEqual(["cc7 ch0=50", "gs 40 11 19 3c"]);
    });

    test("goes out in the order of the file, first the part System Exclusive", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
            m.controllerChange(10, 1, 0, MIDIControllers.mainVolume, 50);
        });
        expect(sentBySeek(midi)).toEqual(["gs 40 11 19 3c", "cc7 ch0=50"]);
    });

    // GM receives GS part messages too
    test("goes out in the order of the file in GM, each form once", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
            m.systemExclusive(20, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
        });
        expect(sentBySeek(midi)).toEqual([
            "GM on",
            "cc7 ch0=50",
            "gs 40 11 19 3c"
        ]);
    });

    test("goes out in the order of the file for the master volume", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x00, 0x04, [127]));
            m.systemExclusive(10, 1, MIDIUtils.deviceControl(0x01, [0, 0x40]));
        });
        expect(sentBySeek(midi)).toEqual([
            "gs 40 00 04 7f",
            "syx 7f 7f 04 01 00 40 f7"
        ]);
    });

    // Reset All Controllers turns the portamento off, whatever CC 65 was
    for (const [name, value] of [
        ["no CC 65", undefined],
        ["CC 65 on", 127],
        ["CC 65 off", 0]
    ] satisfies [string, number | undefined][])
        test(`goes out before Reset All Controllers, with ${name} in between`, () => {
            const midi = songWith((m) => {
                m.systemExclusive(0, 1, XG_ON);
                m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x67, [1]));
                if (value !== undefined)
                    m.controllerChange(
                        20,
                        1,
                        0,
                        MIDIControllers.portamentoOnOff,
                        value
                    );
                m.controllerChange(
                    30,
                    1,
                    0,
                    MIDIControllers.resetAllControllers,
                    0
                );
            });
            expect(sentBySeek(midi)).toEqual([
                "XG on",
                "xg 08 00 67 01",
                "cc121 ch0=0"
            ]);
        });
});

describe("an NRPN or RPN", () => {
    // Vibrato rate
    test("goes out after a part System Exclusive of the same value", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x30, [80]));
            m.nonRegisteredParameter(10, 1, 0, (0x01 << 7) | 0x08, 48 << 7);
        });
        expect(sentBySeek(midi)).toEqual([
            "cc99 ch0=1",
            "cc98 ch0=8",
            "cc38 ch0=0",
            "gs 40 11 30 50",
            "cc6 ch0=48"
        ]);
    });

    // Cutoff, CC 74 on the way isn't needed
    test("replaces the controller of the same value", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x18, [80]));
            m.controllerChange(20, 1, 0, MIDIControllers.brightness, 90);
            m.nonRegisteredParameter(30, 1, 0, (0x01 << 7) | 0x20, 48 << 7);
        });
        expect(sentBySeek(midi)).toEqual([
            "XG on",
            "cc99 ch0=1",
            "cc98 ch0=32",
            "cc38 ch0=0",
            "xg 08 00 18 50",
            "cc6 ch0=48"
        ]);
    });

    // The bend range, a data increment adds to the current value
    test("with a data increment goes out after the value it changes", () => {
        const midi = songWith((m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x23, [66]));
            m.controllerChange(
                20,
                1,
                0,
                MIDIControllers.registeredParameterMSB,
                0
            );
            m.controllerChange(
                20,
                1,
                0,
                MIDIControllers.registeredParameterLSB,
                0
            );
            m.controllerChange(30, 1, 0, MIDIControllers.dataIncrement, 0);
        });
        expect(sentBySeek(midi)).toEqual([
            "XG on",
            "cc101 ch0=0",
            "cc100 ch0=0",
            "xg 08 00 23 42",
            "cc96 ch0=0"
        ]);
    });

    // CC 76 is the vibrato rate too, and part 1 receives channel 0 from tick 10 on
    describe("on a channel that two parts receive", () => {
        const selectVibratoRate = (m: MIDIBuilder, ticks: number) => {
            m.controllerChange(
                ticks,
                1,
                0,
                MIDIControllers.nonRegisteredParameterMSB,
                1
            );
            m.controllerChange(
                ticks,
                1,
                0,
                MIDIControllers.nonRegisteredParameterLSB,
                8
            );
        };

        test("doesn't replace the controller when only one of them has selected it", () => {
            const midi = songWith((m) => {
                selectVibratoRate(m, 0);
                m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.controllerChange(20, 1, 0, MIDIControllers.vibratoRate, 50);
                m.controllerChange(30, 1, 0, MIDIControllers.dataEntryMSB, 48);
            });
            expect(sentBySeek(midi)).toEqual([
                "cc99 ch0=1",
                "cc98 ch0=8",
                "gs 40 12 02 00",
                "cc76 ch0=50",
                "cc6 ch0=48"
            ]);
        });

        test("replaces the controller when both have selected it", () => {
            const midi = songWith((m) => {
                m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                selectVibratoRate(m, 10);
                m.controllerChange(20, 1, 0, MIDIControllers.vibratoRate, 50);
                m.controllerChange(30, 1, 0, MIDIControllers.dataEntryMSB, 48);
            });
            expect(sentBySeek(midi)).toEqual([
                "gs 40 12 02 00",
                "cc99 ch0=1",
                "cc98 ch0=8",
                "cc6 ch0=48"
            ]);
        });
    });
});

test("a drum setup System Exclusive goes out before the program change after it", () => {
    const midi = songWith((m) => {
        m.systemExclusive(0, 1, XG_ON);
        // The level of key 36
        m.systemExclusive(10, 1, MIDIUtils.xg(0x30, 36, 0x02, [100]));
        m.programChange(20, 1, 9, 25);
    });
    expect(sentBySeek(midi)).toEqual([
        "XG on",
        "xg 30 24 02 64",
        "program ch9=25"
    ]);
});

test("a poly pressure goes out before Reset All Controllers, which resets it", () => {
    const midi = songWith((m) => {
        m.polyPressure(0, 1, 0, 60, 90);
        m.controllerChange(10, 1, 0, MIDIControllers.resetAllControllers, 0);
    });
    expect(sentBySeek(midi)).toEqual([
        "poly pressure 60 ch0=90",
        "cc121 ch0=0"
    ]);
});

describe("GM2 Global Parameter Control", () => {
    const globalParameter = (...data: number[]) =>
        MIDIUtils.deviceControl(0x05, [1, 1, 1, 1, ...data]);

    test("messages for different parameters all go out", () => {
        const midi = songWith((m) => {
            // Reverb type, chorus type, reverb time
            m.systemExclusive(10, 1, globalParameter(1, 0, 4));
            m.systemExclusive(20, 1, globalParameter(2, 0, 2));
            m.systemExclusive(30, 1, globalParameter(1, 1, 64));
        });
        expect(sentBySeek(midi)).toEqual([
            "syx 7f 7f 04 05 01 01 01 01 01 00 04 f7",
            "syx 7f 7f 04 05 01 01 01 01 02 00 02 f7",
            "syx 7f 7f 04 05 01 01 01 01 01 01 40 f7"
        ]);
    });

    // Both start with the chorus mod rate
    test("messages with several parameters all go out", () => {
        const midi = songWith((m) => {
            m.systemExclusive(10, 1, globalParameter(2, 1, 10, 2, 20));
            m.systemExclusive(20, 1, globalParameter(2, 1, 10, 3, 30));
        });
        expect(sentBySeek(midi)).toEqual([
            "syx 7f 7f 04 05 01 01 01 01 02 01 0a 02 14 f7",
            "syx 7f 7f 04 05 01 01 01 01 02 01 0a 03 1e f7"
        ]);
    });
});

describe("a System Exclusive escape", () => {
    const escape = (
        m: MIDIBuilder,
        ticks: number,
        track: number,
        data: number[]
    ) => m.addEvent(ticks, track, MIDIMessageTypes.systemExclusiveEscape, data);

    test("with a GS reset drops the values before it", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.modulationWheel, 100);
            escape(m, 10, 1, [0xf0, ...GS_RESET]);
        });
        expect(sentBySeek(midi)).toEqual(["GS reset"]);
    });

    // Playback drops it too, so the reset in it doesn't count
    test("on a port without channels isn't sent", () => {
        const midi = songWith(
            (m) => {
                m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
                m.controllerChange(0, 1, 0, MIDIControllers.pan, 20);
                escape(m, 10, 2, [0xf0, ...GS_RESET]);
            },
            [0, 1]
        );
        expect(sentBySeek(midi)).toEqual(["cc7 ch0=50", "cc10 ch0=20"]);
    });

    test("with a controller goes out after the value before it", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 0);
            escape(m, 10, 1, [0xb0, 0x07, 0x7f]);
        });
        expect(sentBySeek(midi)).toEqual(["cc7 ch0=0", "cc7 ch0=127"]);
    });

    // The first packet has no F7
    describe("that continues a split System Exclusive", () => {
        test("goes out after the first packet", () => {
            const midi = songWith((m) => {
                m.systemExclusive(0, 1, [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b]);
                escape(m, 1, 1, [0x64, 0xf7]);
            });
            expect(sentBySeek(midi)).toEqual([
                "syx 43 10 4c 08 00 0b",
                "64 f7"
            ]);
        });

        test("goes out in file order with a program change of another track", () => {
            const midi = songWith(
                (m) => {
                    m.systemExclusive(
                        0,
                        1,
                        [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b, 0x64]
                    );
                    m.programChange(0, 2, 3, 5);
                    escape(m, 1, 1, [0x00, 0xf7]);
                },
                [0, 0]
            );
            expect(sentBySeek(midi)).toEqual([
                "syx 43 10 4c 08 00 0b 64",
                "program ch3=5",
                "00 f7"
            ]);
        });

        // A voice message between the packets would end the System Exclusive.
        // The analyzer reads the first packet as a part volume, because a GS message has at least 10 bytes
        test("comes right after a first packet that the analyzer reads", () => {
            const midi = songWith((m) => {
                m.controllerChange(0, 1, 0, MIDIControllers.pan, 20);
                m.systemExclusive(
                    10,
                    1,
                    [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x64, 0, 0]
                );
                escape(m, 11, 1, [0x0c, 0xf7]);
            });
            expect(sentBySeek(midi)).toEqual([
                "cc10 ch0=20",
                "syx 41 10 42 12 40 11 19 64 00 00",
                "0c f7"
            ]);
        });
    });
});

// CC 10 also turns the random pan off. The XG pan 0 is random, and without its F7 it goes out in file order
test("CC 10 goes out before a random pan after it", () => {
    const midi = songWith((m) => {
        m.controllerChange(0, 1, 0, MIDIControllers.pan, 64);
        m.systemExclusive(10, 1, [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0e, 0x00]);
    });
    expect(sentBySeek(midi)).toEqual([
        "cc10 ch0=64",
        "syx 43 10 4c 08 00 0e 00"
    ]);
});

// The last note goes out as CC 84, so the next one glides from it like it does in playback
describe("CC 84", () => {
    test("has the last note when portamento is on, also when it was turned on after the note", () => {
        const midi = songWith((m) => {
            m.controllerChange(600, 1, 0, MIDIControllers.portamentoOnOff, 127);
        });
        expect(sentBySeek(midi)).toEqual(["cc65 ch0=127", "cc84 ch0=60"]);
    });

    test("isn't sent when portamento is off", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
            m.systemExclusive(600, 1, MIDIUtils.gs(0x40, 0x16, 0x02, [5]));
            m.controllerChange(700, 1, 0, MIDIControllers.portamentoOnOff, 0);
        });
        expect(sentBySeek(midi)).toEqual([
            "cc65 ch0=127",
            "gs 40 16 02 05",
            "cc65 ch0=0"
        ]);
    });

    // A note uses up a CC 84 of the file only by gliding, and it doesn't glide without a portamento time
    test("gets the last note when a CC 84 of the file is still pending", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
        });
        expect(sentBySeek(midi)).toEqual(["cc84 ch0=60"]);
    });

    test("gets the last note when portamento time 0 keeps a CC 84 of the file pending", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
            m.controllerChange(10, 1, 0, MIDIControllers.portamentoTime, 0);
        });
        expect(sentBySeek(midi)).toEqual(["cc5 ch0=0", "cc84 ch0=60"]);
    });

    // The data increment sends everything that is kept, CC 84 isn't part of that
    test("of the file isn't sent after a note glided from it", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoTime, 10);
            m.controllerChange(5, 1, 0, MIDIControllers.portamentoControl, 50);
            m.controllerChange(10, 1, 0, MIDIControllers.dataIncrement, 0);
        });
        expect(sentBySeek(midi)).toEqual(["cc5 ch0=10", "cc96 ch0=0"]);
    });

    // Key 60 is still held when key 64 ends, so a mono part plays it again
    test("of the file gets the note that a mono part plays again", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.monoModeOn, 0);
            addNote(m, 10, 50, 1, 0);
            addNote(m, 20, 40, 1, 0, 64);
            m.controllerChange(30, 1, 0, MIDIControllers.portamentoControl, 50);
            addNote(m, 480, 960, 1, 0, 67);
        });
        expect(sentBySeek(midi, 400)).toEqual(["cc126 ch0=0", "cc84 ch0=60"]);
    });

    test("isn't sent when a reset follows the note", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
            addNote(m, 10, 20, 1, 0);
            m.addEvent(30, 1, MIDIMessageTypes.systemExclusiveEscape, [
                0xf0,
                ...GS_RESET
            ]);
            addNote(m, 480, 960, 1, 1);
        });
        expect(sentBySeek(midi, 400)).toEqual(["GS reset"]);
    });

    // It would be damaged too, a CC has 7 bits
    test("isn't sent when the one of the file is damaged", () => {
        const midi = songWith((m) => {
            m.addEvent(0, 1, MIDIMessageTypes.controllerChange, [0x54, 0x85]);
        });
        expect(sentBySeek(midi, 400)).toEqual([]);
    });

    describe("goes to the channel that the part receives", () => {
        // Part 0 receives nothing, part 2 receives its channel
        test("when only another part receives channel 0", () => {
            const midi = songWith((m) => {
                m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
                m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0]));
                m.controllerChange(
                    10,
                    1,
                    0,
                    MIDIControllers.portamentoOnOff,
                    127
                );
            });
            expect(sentBySeek(midi)).toEqual([
                "gs 40 11 02 10",
                "gs 40 13 02 00",
                "cc65 ch0=127",
                "cc84 ch0=60"
            ]);
        });

        test("when two parts swap their channels after the note", () => {
            const midi = songWith((m) => {
                m.systemExclusive(600, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [1]));
                m.systemExclusive(610, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.controllerChange(
                    620,
                    1,
                    1,
                    MIDIControllers.portamentoOnOff,
                    127
                );
            });
            expect(sentBySeek(midi)).toEqual([
                "gs 40 11 02 01",
                "gs 40 12 02 00",
                "cc65 ch1=127",
                "cc84 ch1=60"
            ]);
        });
    });

    // It reaches all parts on the channel, so they have to want the same note
    describe("on a channel that two parts receive", () => {
        test("goes out once for the same note", () => {
            const midi = songWith((m) => {
                m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.controllerChange(
                    10,
                    1,
                    0,
                    MIDIControllers.portamentoOnOff,
                    127
                );
            });
            expect(sentBySeek(midi)).toEqual([
                "gs 40 12 02 00",
                "cc65 ch0=127",
                "cc84 ch0=60"
            ]);
        });

        test("isn't sent when only one of them has portamento on", () => {
            const midi = songWith((m) => {
                m.controllerChange(
                    0,
                    1,
                    0,
                    MIDIControllers.portamentoOnOff,
                    127
                );
                m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            });
            expect(sentBySeek(midi)).toEqual([
                "cc65 ch0=127",
                "gs 40 12 02 00"
            ]);
        });

        // Part 1 moves to channel 0 at tick 300
        test("isn't sent when they played different notes", () => {
            const midi = midiFile([0], (m) => {
                for (const channel of [0, 1])
                    m.controllerChange(
                        0,
                        1,
                        channel,
                        MIDIControllers.portamentoOnOff,
                        127
                    );
                addNote(m, 100, 150, 1, 0);
                addNote(m, 200, 250, 1, 1, 64);
                m.systemExclusive(300, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                addNote(m, 960, 1000, 1, 2, 70);
            });
            expect(sentBySeek(midi, 280)).toEqual([
                "cc65 ch0=127",
                "cc65 ch1=127",
                "cc84 ch0=60",
                "cc84 ch1=64"
            ]);
            expect(sentBySeek(midi, 500)).toEqual([
                "cc65 ch0=127",
                "cc65 ch1=127",
                "gs 40 12 02 00"
            ]);
        });
    });
});

// Playback sends these as they are, and they don't replace a value of another part or key
describe("a damaged message", () => {
    test("with a poly pressure key above 127 goes out as it is", () => {
        const midi = songWith((m) => {
            m.addEvent(0, 1, MIDIMessageTypes.polyPressure, [0x85, 0x40]);
        });
        expect(sentBySeek(midi)).toEqual(["a0 85 40"]);
    });

    test("with a poly pressure above 127 goes out after the one of another key", () => {
        const midi = songWith((m) => {
            m.polyPressure(0, 1, 0, 62, 64);
            m.addEvent(10, 1, MIDIMessageTypes.polyPressure, [0x3c, 0x85]);
        });
        expect(sentBySeek(midi)).toEqual([
            "poly pressure 62 ch0=64",
            "a0 3c 85"
        ]);
    });

    test("with a controller number above 127 goes out after the controller of another part", () => {
        const midi = songWith((m) => {
            m.controllerChange(0, 1, 1, MIDIControllers.undefinedCC3, 77);
            m.addEvent(10, 1, MIDIMessageTypes.controllerChange, [0x96, 0x10]);
        });
        expect(sentBySeek(midi)).toEqual(["cc3 ch1=77", "b0 96 10"]);
    });

    test("with a velocity above 127 is a note, so it isn't sent", () => {
        const midi = songWith((m) => {
            m.addEvent(0, 1, MIDIMessageTypes.noteOn, [0x40, 0x85]);
            m.addEvent(10, 1, MIDIMessageTypes.noteOff, [0x40, 0x00]);
        });
        expect(sentBySeek(midi)).toEqual([]);
    });
});

// Playback ignores it too
test("a system reset (FF) isn't sent and doesn't drop a value", () => {
    // A file can't hold it, FF is a meta event there
    const m = new MIDIBuilder({ name: "system reset", format: 1 });
    m.addTrack("port 0", 0);
    addNote(m, 480, 960, 1, 0);
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    m.addEvent(5, 1, MIDIMessageTypes.reset, []);
    m.addTrack("port 1", 1);
    m.addEvent(10, 2, MIDIMessageTypes.reset, []);
    m.flush();
    expect(sentBySeek(m)).toEqual(["cc7 ch0=50"]);
});
