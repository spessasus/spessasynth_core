// Assertion tests for the messages that go out to an external device and their ports, in playback and in a seek.
import { describe, expect, test } from "vitest";
import {
    type BasicMIDI,
    MIDIControllers,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog
} from "../../src";
import { describeMessage } from "../utils/describe_message";
import { addNote, GM_ON, GS_RESET, midiFile } from "../utils/midi_file";
import { makeExternalSequencer, playFor } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

// The sequencer sends CC 64 and CC 123 on every channel when it stops and before a seek
const withoutStops = (sent: string[]) =>
    sent.filter((s) => !/cc(64|123) /.test(s));

function sentByPlayback(midi: BasicMIDI) {
    const { seq, sent } = makeExternalSequencer(midi);
    sent.length = 0;
    seq.play();
    playFor(seq, midi.duration + 1);
    return withoutStops(sent);
}

// What a seek to the end sends after its own reset
function sentBySeek(midi: BasicMIDI) {
    const { seq, sent } = makeExternalSequencer(midi);
    sent.length = 0;
    seq.currentTime = midi.duration;
    return withoutStops(sent).slice(1);
}

// The text of a message doesn't have it
test("a note goes out with its velocity", () => {
    const midi = midiFile([0], (m) => {
        m.noteOn(0, 1, 2, 60, 35);
        m.noteOff(480, 1, 2, 60, 20);
    });
    const { seq } = makeExternalSequencer(midi);
    const messages = new Array<number[]>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") messages.push(e.data.message);
    };
    seq.play();
    playFor(seq, midi.duration + 1);
    expect(messages.slice(0, 2)).toEqual([
        [0x92, 60, 35],
        [0x82, 60, 20]
    ]);
});

const NOTE = ["note 60 ch0", "note off 60 ch0"];

// It has no channels, so only what reaches another port goes out from it
describe("a port without notes", () => {
    // Testcase: KYCMID/43551.KYC.mid
    test("sends a reset on the port with notes, but no part setup and no program change", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 2, GS_RESET);
            m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x1b, 0x15, [2]));
            m.programChange(0, 2, 0, 40);
            addNote(m, 480, 720, 1, 0);
        });
        expect(sentByPlayback(midi)).toEqual(["GS reset", ...NOTE]);
        expect(sentBySeek(midi)).toEqual(["GS reset"]);
    });

    // XG part numbers and block 50 reach port A from port B. Port 12 is in another group of 4 ports
    test("sends a part System Exclusive when it reaches a part of the port with notes", () => {
        const midi = midiFile([0, 1, 12], (m) => {
            addNote(m, 480, 960, 1, 0);
            m.systemExclusive(0, 2, MIDIUtils.xg(0x08, 0x00, 0x0b, [32]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x50, 0x12, 0x19, [33]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x12, 0x19, [34]));
            m.controllerChange(0, 2, 3, MIDIControllers.mainVolume, 71);
            m.systemExclusive(0, 3, MIDIUtils.xg(0x08, 0x02, 0x0b, [35]));
        });
        const sent = ["port 1: xg 08 00 0b 20", "port 1: gs 50 12 19 21"];
        expect(sentByPlayback(midi)).toEqual([...sent, ...NOTE]);
        expect(sentBySeek(midi)).toEqual(sent);
    });

    test("sends a master volume on the port with notes, in GM too", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.systemExclusive(10, 2, MIDIUtils.gs(0x40, 0x00, 0x04, [100]));
            addNote(m, 480, 960, 1, 0);
        });
        const sent = ["GM on", "gs 40 00 04 64"];
        expect(sentByPlayback(midi)).toEqual([...sent, ...NOTE]);
        expect(sentBySeek(midi)).toEqual(sent);
    });

    // Port C doesn't receive block 50, so there it would do nothing
    test("keeps a master volume that the port with notes doesn't receive", () => {
        const midi = midiFile([2, 0], (m) => {
            m.systemExclusive(0, 2, MIDIUtils.gs(0x50, 0x00, 0x04, [127]));
            addNote(m, 480, 960, 1, 0);
        });
        expect(sentByPlayback(midi)).toEqual([
            "gs 50 00 04 7f",
            "port 2: note 60 ch0",
            "port 2: note off 60 ch0"
        ]);
        expect(sentBySeek(midi)).toEqual(["gs 50 00 04 7f"]);
    });

    test("keeps a PARTIAL RESERVE, which is for its own parts", () => {
        const reserve = [10, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0];
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x01, 0x10, reserve));
            addNote(m, 480, 960, 1, 0);
        });
        const sent = [
            "port 1: gs 40 01 10 0a 02 02 02 02 02 02 02 02 02 00 00 00 00 00 00"
        ];
        expect(sentByPlayback(midi)).toEqual([...sent, ...NOTE]);
        expect(sentBySeek(midi)).toEqual(sent);
    });

    // An unknown message, an XG part and the part of an XG variation
    test("keeps the messages whose meaning may depend on the port", () => {
        const midi = midiFile([0, 2, 1, 4], (m) => {
            m.systemExclusive(0, 3, [0x7d, 0x01, 0x02, 0xf7]);
            m.systemExclusive(0, 3, MIDIUtils.xg(0x08, 0x00, 0x03, [5]));
            m.systemExclusive(0, 4, MIDIUtils.xg(0x02, 0x01, 0x5b, [0]));
            addNote(m, 480, 960, 1, 0);
            addNote(m, 480, 960, 2, 0);
        });
        const sent = [
            "port 1: syx 7d 01 02 f7",
            "port 1: xg 08 00 03 05",
            "port 4: xg 02 01 5b 00"
        ];
        expect(sentByPlayback(midi)).toEqual([
            ...sent,
            "note 60 ch0",
            "port 2: note 60 ch0",
            "note off 60 ch0",
            "port 2: note off 60 ch0"
        ]);
        expect(sentBySeek(midi)).toEqual(sent);
    });

    // Part 16 listens to port A then, so port B has channels but still no notes of its own
    test("keeps an RX PORT message, but not a master volume", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x00, 0x04, [100]));
            m.programChange(10, 1, 0, 21);
            addNote(m, 480, 960, 1, 0);
        });
        expect(sentByPlayback(midi)).toEqual([
            "port 1: gs 00 01 11 00",
            "gs 40 00 04 64",
            "program ch0=21",
            ...NOTE
        ]);
        expect(sentBySeek(midi)).toEqual([
            "port 1: gs 00 01 11 00",
            "program ch0=21",
            "gs 40 00 04 64"
        ]);
    });

    test("keeps an XG dump of a part in one piece, but not a SYSTEM dump", () => {
        const dump = (address: number[], data: number[]) => {
            const body = [0x00, data.length, ...address, ...data];
            const sum = body.reduce((a, b) => a + b, 0);
            return [0x43, 0x00, 0x4c, ...body, -sum & 0x7f, 0xf7];
        };
        const part = new Array<number>(0x29).fill(0x40);
        part[0x03] = 0x10;
        part[0x04] = 0x01;
        const partDump = dump([0x08, 0x01, 0x00], part);
        const systemDump = dump([0, 0, 0], [0, 4, 0, 0, 0x64, 0, 0x40]);
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 2, partDump);
            m.systemExclusive(0, 2, systemDump);
            addNote(m, 480, 960, 1, 0);
        });
        const sent = [
            `port 1: ${describeMessage([0xf0, ...partDump])}`,
            describeMessage([0xf0, ...systemDump])
        ];
        expect(sentByPlayback(midi)).toEqual([...sent, ...NOTE]);
        expect(sentBySeek(midi)).toEqual(sent);
    });
});

// The file already has its ports
test("the port select of a file (F5) isn't sent", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, [0xf5, 0x02, 0xf7]);
        m.addEvent(
            0,
            1,
            MIDIMessageTypes.systemExclusiveEscape,
            [0xf0, 0xf5, 0x03, 0xf7]
        );
        m.programChange(10, 1, 3, 6);
        addNote(m, 480, 960, 1, 0);
    });
    expect(sentByPlayback(midi)).toEqual(["program ch3=6", ...NOTE]);
    expect(sentBySeek(midi)).toEqual(["program ch3=6"]);
});

// The synthesizer keeps the 32 channels of the first song
test("a song after one with more ports goes by its own ports", () => {
    const twoPorts = midiFile([0, 1], (m) => {
        addNote(m, 0, 240, 1, 0);
        addNote(m, 0, 240, 2, 0);
    });
    const onePort = midiFile([0, 1], (m) => {
        m.systemExclusive(0, 2, GS_RESET);
        m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x11, 0x19, [0]));
        m.programChange(0, 2, 0, 12);
        addNote(m, 480, 960, 1, 0);
    });
    const { seq, sent } = makeExternalSequencer(twoPorts, onePort);
    seq.play();
    playFor(seq, 0.1);
    seq.songIndex = 1;
    sent.length = 0;
    playFor(seq, 0.6);
    expect(sent).toEqual(["GS reset", "note 60 ch0"]);
    sent.length = 0;
    seq.currentTime = 0.6;
    // The first reset is the seek's own
    expect(withoutStops(sent)).toEqual(["GS reset", "GS reset"]);
});

test("a port that gets notes in an edit of the loaded song keeps its messages", () => {
    const midi = midiFile([0, 1], (m) => {
        m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x00, 0x04, [100]));
        addNote(m, 480, 960, 1, 0);
    });
    const { seq, sent } = makeExternalSequencer(midi);
    midi.tracks[2].pushEvents([
        new MIDIMessage(480, 0x90, new Uint8Array([62, 100])),
        new MIDIMessage(960, 0x80, new Uint8Array([62, 64]))
    ]);
    midi.flush();
    sent.length = 0;
    seq.currentTime = midi.duration;
    expect(sent).toContain("port 1: gs 40 00 04 64");
    expect(sent).not.toContain("gs 40 00 04 64");
});

// Port A can have another device
test("the sequencer's own reset goes to the port that the song plays on", () => {
    const { seq, sent } = makeExternalSequencer(
        midiFile([1], (m) => {
            addNote(m, 480, 960, 1, 0);
        })
    );
    sent.length = 0;
    seq.currentTime = 0;
    expect(withoutStops(sent)).toEqual(["port 1: GS reset"]);
});
