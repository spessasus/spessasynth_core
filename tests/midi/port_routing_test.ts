// Assertion tests for the ports of a MIDI file: which channels its tracks and parts get and which of them play.
import { describe, expect, test } from "vitest";
import {
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SongLoader,
    SpessaLog,
    type SpessaSynthSequencer
} from "../../src";
import {
    addNote,
    addPort,
    dropPortEvents,
    GS_RESET,
    midiFile,
    XG_ON
} from "../utils/midi_file";
import { controllerOf, playAndSeek } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

// The programs of the parts, without the parts on program 0
const programsOf = ({ synth }: SpessaSynthSequencer) =>
    Object.fromEntries(
        [...synth.midiChannels.entries()]
            .map(([part, { patch }]) => [part, patch.program])
            .filter(([, program]) => program !== 0)
    ) as Record<number, number>;

// A port has the 16 channels of its device port, A to D in each group of 4 ports.
// Whole groups without a note are left out
describe("the channels of the ports", () => {
    for (const [name, ports, offsets] of [
        ["don't depend on the order of the ports", [1, 0], [16, 0]],
        ["leave a gap for port B", [0, 2], [0, 32]],
        ["leave a gap for port B, whatever the order is", [2, 0], [32, 0]],
        ["leave a gap for ports B and C", [0, 3], [0, 48]],
        ["leave a gap for port A", [1, 2], [16, 32]],
        ["leave a gap for ports A and C", [1, 3], [16, 48]],
        ["leave a gap for ports A and B", [2], [32]],
        ["go on with port 4 in the second group", [0, 3, 4], [0, 48, 64]],
        ["put port 5 on port B of the second group", [1, 5], [16, 80]],
        ["leave out the empty groups in between", [0, 15], [0, 112]],
        ["leave out the first group", [9, 7], [80, 48]]
    ] satisfies [string, number[], number[]][])
        test(name, () => {
            const midi = midiFile(ports, (m) => {
                for (const i of ports.keys()) addNote(m, 0, 240, i + 1, 0);
            });
            expect(ports.map((p) => midi.getPortOffset(p))).toEqual(offsets);
        });
});

describe("a track that switches its port", () => {
    test("plays on both ports", () => {
        const midi = midiFile([0], (m) => {
            m.programChange(0, 1, 2, 10);
            addNote(m, 0, 240, 1, 2);
            addPort(m, 480, 1, 1);
            m.programChange(480, 1, 2, 20);
            addNote(m, 480, 720, 1, 2);
        });
        expect(midi.tracks[1].port).toBe(0);
        expect(midi.usedParts).toEqual(new Set([2, 18]));
        for (const [how, seq] of playAndSeek(midi))
            expect(programsOf(seq), how).toEqual({ 2: 10, 18: 20 });
    });

    // Testcase: GEOCITIES_MIDI_ARCHIVE/5/5x.MID (starts on port 9, plays on ports 0 to 3)
    test("doesn't use the port it starts on without a note there", () => {
        const midi = midiFile([9], (m) => {
            addPort(m, 0, 1, 0);
            addNote(m, 0, 240, 1, 0);
            addPort(m, 480, 1, 1);
            addNote(m, 480, 720, 1, 2);
        });
        expect(midi.usedParts).toEqual(new Set([0, 18]));
        const offsets = [0, 1, 9].map((p) => midi.getPortOffset(p));
        expect(offsets).toEqual([0, 16, 80]);
        const copy = BasicMIDI.copyFrom(midi);
        expect([0, 1, 9].map((p) => copy.getPortOffset(p))).toEqual(offsets);
    });

    test("needs no channels for a port after its last note", () => {
        const midi = midiFile([0], (m) => {
            addNote(m, 0, 240, 1, 0);
            addPort(m, 480, 1, 1);
        });
        expect(midi.midiChannelCount).toBe(16);
        expect(midi.isMultiPort).toBe(false);
        expect(midi.getPortOffset(1)).toBe(16);
        for (const [how, { synth }] of playAndSeek(midi))
            expect(synth.midiChannels, how).toHaveLength(16);
    });

    // Testcase: poly1079.mid
    test("starts on the last one of several port events at the same tick", () => {
        const m = new MIDIBuilder({ name: "start port", format: 0 });
        dropPortEvents(m, 0);
        m.programChange(0, 0, 0, 40);
        addPort(m, 0, 0, 1);
        addPort(m, 0, 0, 0);
        addNote(m, 0, 240, 0, 0);
        m.flush();
        const midi = SongLoader.fromArrayBuffer(m.writeMIDI());
        expect(midi.tracks[0].port).toBe(0);
        // The program change is before the port events
        for (const [how, seq] of playAndSeek(midi))
            expect(programsOf(seq), how).toEqual({ 0: 40 });
    });
});

describe("a port event", () => {
    test("without data is ignored", () => {
        const midi = midiFile([0], (m) => {
            addNote(m, 0, 240, 1, 0);
            m.addEvent(300, 1, MIDIMessageTypes.midiPort, []);
            m.programChange(480, 1, 0, 30);
            addNote(m, 480, 720, 1, 0);
        });
        for (const [how, seq] of playAndSeek(midi))
            expect(programsOf(seq), how).toEqual({ 0: 30 });
    });

    test("above 127 is ignored", () => {
        const midi = midiFile([0, 0, 1], (m) => {
            addNote(m, 0, 240, 1, 0);
            dropPortEvents(m, 2);
            addPort(m, 0, 2, 200);
            addNote(m, 0, 240, 2, 3);
            addNote(m, 0, 240, 3, 8);
            // It stays on port B
            addPort(m, 300, 3, 200);
            addNote(m, 480, 720, 3, 9);
        });
        expect(midi.usedParts).toEqual(new Set([0, 3, 24, 25]));
        expect(midi.getPortOffset(200)).toBeUndefined();
    });

    // FF 7F 04 43 00 01 pp, which XGworks writes. FF as the port means none.
    // Testcase: R-loveLM.mid (the MU2000 Light Mix demo, it has no FF 21 and no port names)
    describe("of Yamaha", () => {
        const addYamahaPort = (
            m: MIDIBuilder,
            track: number,
            ...data: number[]
        ) => {
            m.addEvent(0, track, MIDIMessageTypes.sequenceSpecific, [
                0x43,
                0x00,
                0x01,
                ...data
            ]);
        };

        test("works like the MIDI Port event", () => {
            const midi = midiFile([0, 0, 0, 0], (m) => {
                for (const [i, port] of [0, 1, 2, 0xff].entries()) {
                    dropPortEvents(m, i + 1);
                    addYamahaPort(m, i + 1, port);
                    addNote(m, 0, 240, i + 1, i);
                }
            });
            expect(midi.usedParts).toEqual(new Set([0, 17, 34, 3]));
            expect(midi.midiChannelCount).toBe(48);
        });

        test("replaces a MIDI Port event before it", () => {
            const midi = midiFile([1], (m) => {
                addYamahaPort(m, 1, 2);
                m.programChange(0, 1, 7, 40);
                addNote(m, 0, 240, 1, 7);
            });
            expect(midi.usedParts).toEqual(new Set([39]));
            for (const [how, seq] of playAndSeek(midi))
                expect(programsOf(seq), how).toEqual({ 39: 40 });
        });

        test("has 4 data bytes, one with 5 is something else", () => {
            const midi = midiFile([1], (m) => {
                addYamahaPort(m, 1, 2, 0);
                addNote(m, 0, 240, 1, 8);
            });
            expect(midi.tracks[1].port).toBe(1);
            expect(midi.usedParts).toEqual(new Set([24]));
        });
    });
});

describe("a track without notes", () => {
    // Testcase: musescore/Undertale_Yellow_OST.mid ("Harpsichord" setup track for port B)
    test("can have its port event after the channel setup, like MuseScore writes it", () => {
        const midi = midiFile([0, 0, 1], (m) => {
            addNote(m, 0, 240, 1, 0);
            dropPortEvents(m, 2);
            m.programChange(0, 2, 3, 6);
            addPort(m, 0, 2, 1);
            addNote(m, 0, 240, 3, 3);
        });
        expect(midi.tracks[2].port).toBe(1);
        for (const [how, seq] of playAndSeek(midi))
            expect(programsOf(seq), how).toEqual({ 19: 6 });
    });
});

describe("a port without notes", () => {
    // A reset there resets the whole device like on real hardware (verified on 88emu).
    // Testcase: KYCMID/43551.KYC.mid (a reset and part setup for an unused port B after port A's)
    test("has no channels, only its reset does something", () => {
        const drumMap = (map: number) => MIDIUtils.gs(0x40, 0x1b, 0x15, [map]);
        const midi = midiFile([0, 12], (m) => {
            // The conductor track sets up part 10 of port A as drums, then that of port B
            m.systemExclusive(0, 0, GS_RESET);
            m.systemExclusive(0, 0, drumMap(2));
            addPort(m, 0, 0, 1);
            m.systemExclusive(0, 0, GS_RESET);
            m.systemExclusive(0, 0, drumMap(1));
            addPort(m, 0, 0, 0);
            addNote(m, 480, 720, 1, 10, 36);
            m.programChange(0, 2, 0, 40);
        });
        expect(midi.midiChannelCount).toBe(16);
        // The ports keep their position. The group of port 12 comes after the one of port A
        const offsets = [0, 1, 12].map((p) => midi.getPortOffset(p));
        expect(offsets).toEqual([0, 16, 64]);
        for (const [how, seq] of playAndSeek(midi)) {
            const { midiChannels } = seq.synth;
            expect(midiChannels, how).toHaveLength(16);
            expect(midiChannels[10].midiParameters.drumMap, how).toBe(0);
            expect(programsOf(seq), how).toEqual({});
        }
    });

    // XG part numbers and block 50 reach port A from port B, and a master volume reaches the whole device.
    // Block 40 from port B is for its own missing parts, and nothing else from port 12 reaches port A
    test("reaches the parts of another port in its group", () => {
        const midi = midiFile([0, 1, 12], (m) => {
            addNote(m, 480, 960, 1, 0);
            m.systemExclusive(0, 2, MIDIUtils.xg(0x08, 0x00, 0x0b, [32]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x50, 0x12, 0x19, [33]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x12, 0x19, [34]));
            m.systemExclusive(0, 3, MIDIUtils.xg(0x08, 0x02, 0x0b, [35]));
            m.systemExclusive(0, 3, MIDIUtils.gs(0x40, 0x00, 0x04, [64]));
        });
        for (const [how, seq] of playAndSeek(midi)) {
            const volumes = [0, 1, 2].map((part) =>
                controllerOf(seq, part, MIDIControllers.mainVolume)
            );
            expect(volumes, how).toEqual([32, 33, 100]);
            expect(seq.synth.midiChannels, how).toHaveLength(16);
            expect(seq.synth.midiParameters.volume, how).toBe(64 / 127);
        }
    });

    describe("gets channels when one of its parts receives a channel with notes", () => {
        // Part 16 receives channel 0 of port A
        for (const [name, message] of [
            ["with an XG Rcv CHANNEL", MIDIUtils.xg(0x08, 16, 0x04, [0])],
            ["with a GS RX PORT", MIDIUtils.gs(0x00, 0x01, 0x11, [0])]
        ] satisfies [string, number[]][])
            test(name, () => {
                const midi = midiFile([0, 1], (m) => {
                    m.systemExclusive(0, 2, message);
                    m.programChange(10, 1, 0, 33);
                    addNote(m, 20, 240, 1, 0);
                });
                expect(midi.midiChannelCount).toBe(32);
                expect(midi.usedParts).toEqual(new Set([0, 16]));
                for (const [how, seq] of playAndSeek(midi)) {
                    expect(seq.synth.midiChannels, how).toHaveLength(32);
                    expect(programsOf(seq), how).toEqual({ 0: 33, 16: 33 });
                }
            });

        // Part 32 is on port C, and the message comes from port B. An XG part number counts from port A
        test("with an XG Rcv CHANNEL from another port", () => {
            const midi = midiFile([0, 1], (m) => {
                m.systemExclusive(0, 1, XG_ON);
                m.systemExclusive(0, 2, MIDIUtils.xg(0x08, 32, 0x04, [1]));
                addNote(m, 20, 240, 1, 1);
            });
            expect(midi.midiChannelCount).toBe(48);
            expect(midi.usedParts).toEqual(new Set([1, 32]));
        });
    });
});

describe("a track without a port event", () => {
    test("plays on the lowest port with notes", () => {
        const midi = midiFile([0, 2, 0], (m) => {
            // Port 0 has no note, because the track switches before it plays
            addPort(m, 0, 1, 1);
            addNote(m, 0, 240, 1, 0);
            addNote(m, 0, 240, 2, 1);
            dropPortEvents(m, 3);
            addNote(m, 0, 240, 3, 2);
        });
        expect(midi.tracks[3].port).toBe(1);
        expect(midi.usedParts).toEqual(new Set([16, 33, 18]));
        expect(midi.midiChannelCount).toBe(48);
    });

    // The port of a track without notes says nothing then
    test("shares its channels with every port when it is the only one with notes", () => {
        const midi = midiFile([3, 1, 0], (m) => {
            // A note off
            m.noteOn(240, 1, 0, 60, 0);
            m.programChange(0, 2, 0, 40);
            dropPortEvents(m, 3);
            addNote(m, 0, 240, 3, 0);
        });
        expect(midi.isMultiPort).toBe(false);
        expect(midi.getPortOffset(1)).toBe(0);
        expect(midi.midiChannelCount).toBe(16);
        for (const [how, seq] of playAndSeek(midi))
            expect(programsOf(seq), how).toEqual({ 0: 40 });
    });

    // Names such as A01 and B02 name the port
    describe("goes by its name", () => {
        const namedTracks = (names: [string, boolean][]) => {
            const m = new MIDIBuilder({ name: "names", format: 1 });
            for (const [i, [name, hasNote]] of names.entries()) {
                m.addTrack(name);
                dropPortEvents(m, i + 1);
                if (hasNote) addNote(m, 0, 240, i + 1, i);
                else
                    m.systemExclusive(
                        0,
                        i + 1,
                        MIDIUtils.xg(0x08, 0x00, 0x07, [0])
                    );
            }
            m.flush();
            return SongLoader.fromArrayBuffer(m.writeMIDI());
        };

        test("when every track with notes has such a name", () => {
            const midi = namedTracks([
                ["A01", true],
                ["A02", true],
                ["B01", true]
            ]);
            expect(midi.usedParts).toEqual(new Set([0, 1, 18]));
        });

        // Testcase: KR.Palto47 (the XG setup is there)
        test("when only a track without notes has another name", () => {
            const midi = namedTracks([
                ["XG SysEx", false],
                ["A01", true],
                ["B01", true]
            ]);
            expect(midi.tracks[1].port).toBe(0);
            expect(midi.usedParts).toEqual(new Set([1, 18]));
        });

        test("but not when a track with notes has another name", () => {
            const midi = namedTracks([
                ["A01", true],
                ["Lead", true],
                ["B01", true]
            ]);
            expect(midi.usedParts).toEqual(new Set([0, 1, 2]));
        });
    });
});

describe("the parts that play", () => {
    test("are those of the channels with notes", () => {
        const midi = midiFile([0, 1], (m) => {
            addNote(m, 15, 100, 1, 3);
            addNote(m, 20, 100, 2, 5);
        });
        expect(midi.usedParts).toEqual(new Set([3, 21]));
    });

    test("don't have those with Rx OFF, and the first note on is the first one of the file then", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
            addNote(m, 30, 480, 1, 0);
        });
        expect(midi.usedParts).toEqual(new Set());
        expect(midi.firstNoteOn).toBe(30);
    });

    // Part 0 receives channel 1 until the reset, so no part gets the first note
    test("receive their own channel again after a reset", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [1]));
            addNote(m, 5, 8, 1, 0);
            m.systemExclusive(10, 1, GS_RESET);
            addNote(m, 20, 480, 1, 0);
        });
        expect(midi.usedParts).toEqual(new Set([0]));
        expect(midi.firstNoteOn).toBe(20);
    });

    // The MIDIData class of spessasynth_lib has no timeline
    test("are still known in a copy without the events", () => {
        class MetadataOnly extends BasicMIDI {
            public copyMetadata(midi: BasicMIDI) {
                this.copyMetadataFrom(midi);
            }
        }
        const copy = new MetadataOnly();
        copy.copyMetadata(
            midiFile([1], (m) => {
                addNote(m, 0, 240, 1, 2);
            })
        );
        expect(copy.timeline).toHaveLength(0);
        expect(copy.usedParts).toEqual(new Set([18]));
    });
});

test("a note on with velocity 0 isn't the first note on or the start of the loop", () => {
    const midi = midiFile([0], (m) => {
        m.noteOn(10, 1, 0, 60, 0);
        addNote(m, 20, 480, 1, 0, 62);
    });
    expect(midi.firstNoteOn).toBe(20);
    expect(midi.loop.start).toBe(20);
});
