// Assertion tests for the MIDI editor in files with several ports.
import { describe, expect, test } from "vitest";
import {
    MIDIControllers,
    MIDIMessage,
    MIDIUtils,
    type ModifyMIDIOptions,
    SpessaLog,
    SpessaSynthProcessor,
    snapshotToModification
} from "../../../src";
import { eventsOf } from "../../utils/describe_message";
import {
    addNote,
    addPort,
    dropPortEvents,
    GS_RESET,
    midiFile,
    XG_ON
} from "../../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const atStart = (change: ModifyMIDIOptions) => [{ ticks: 0, change }];

test("clearing a part removes its messages in every track of its port", () => {
    const midi = midiFile([0, 0, 1], (m) => {
        m.programChange(0, 1, 3, 10);
        addNote(m, 0, 240, 1, 3);
        // MuseScore writes the port event after the setup
        dropPortEvents(m, 2);
        m.programChange(0, 2, 3, 6);
        addPort(m, 0, 2, 1);
        addNote(m, 0, 240, 3, 3);
    });
    midi.modify(atStart({ channels: new Map([[19, "clear"]]) }));
    const voiceMessages = midi.tracks.map(
        ({ events }) =>
            events.filter((e) => e.statusByte >= 0x80 && e.statusByte < 0xf0)
                .length
    );
    // Only those of channel 3 on port A are left
    expect(voiceMessages).toEqual([0, 3, 0, 0]);
});

// Parts 32 and 33 on port C receive port A
test("a lock on another port puts the track back on its own port", () => {
    const midi = midiFile([0, 2], (m) => {
        const [conductor] = m.tracks;
        dropPortEvents(m, 0);
        m.systemExclusive(0, 0, GS_RESET);
        for (const part of [32, 33])
            conductor.pushEvents(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "rxPort",
                        value: 0
                    },
                    { ticks: 0, port: 0, preferredSystem: "gs" }
                )
            );
        m.systemExclusive(5, 0, MIDIUtils.gs(0x40, 0x11, 0x00, [8, 5]));
        // The builder keeps voice messages off the conductor track, the file format allows them
        conductor.pushEvents(
            MIDIMessage.controllerChange(600, 0, MIDIControllers.pan, 30),
            MIDIMessage.controllerChange(700, 1, MIDIControllers.pan, 40)
        );
        for (const track of [1, 2])
            for (const channel of [0, 1]) addNote(m, 480, 720, track, channel);
    });
    const randomPan = { midiParams: { randomPan: true } };
    midi.modify(
        atStart({
            channels: new Map([
                [32, randomPan],
                [33, randomPan]
            ])
        })
    );
    // The first port event sets the port that the track starts on, so there has to be one for port A first
    expect(eventsOf(midi, 0)).toEqual([
        "0: GS reset",
        "0: gs 00 01 21 00",
        "0: gs 00 01 22 00",
        "5: gs 40 11 00 08 05",
        "600: cc10 ch0=30",
        "600: port 0",
        "600: port 2",
        "600: gs 40 11 1c 00",
        "600: port 0",
        "700: cc10 ch1=40",
        "700: port 2",
        "700: gs 40 12 1c 00",
        "700: port 0"
    ]);
    expect(midi.tracks[0].port).toBe(0);
});

test("an XG part message has the full part number on any port", () => {
    const midi = midiFile([0, 1], (m) => {
        m.systemExclusive(0, 0, XG_ON);
        addNote(m, 0, 240, 1, 0);
        addNote(m, 10, 240, 2, 4);
    });
    midi.modify(
        atStart({
            channels: new Map([[20, { midiParams: { dryLevel: 50 } }]])
        })
    );
    expect(eventsOf(midi, 2)).toEqual([
        "0: port 1",
        "10: xg 08 14 11 32",
        "10: note 60 ch4"
    ]);
});

// Sends the part of insertion 1 to a port and writes the locked insertion into a song.
// The events are the port events and part messages of the conductor track
function insertionPart(port: number, part: number) {
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(XG_ON);
    synth.systemExclusive(MIDIUtils.xg(0x03, 0x00, 0x0c, [part]), { port });
    synth.setSystemParameter("xgInsertionLock", true);
    const snapshot = synth.getSnapshot();
    const midi = midiFile([0, 4], (m) => {
        m.systemExclusive(0, 0, XG_ON);
        addNote(m, 480, 720, 1, 2);
        addNote(m, 480, 720, 2, 2);
    });
    midi.modify([snapshotToModification(snapshot)]);
    return {
        part: snapshot.xgInsertionPartChannels[0],
        events: eventsOf(midi, 0).filter((e) => /port|xg 03 00 0c/.test(e))
    };
}

describe("the locked XG insertion part of a snapshot", () => {
    test("goes out on port A of its group", () => {
        expect(insertionPart(4, 2)).toEqual({
            part: 66,
            events: ["0: port 0", "0: port 4", "0: xg 03 00 0c 02", "0: port 0"]
        });
    });

    // Port -1 has no parts
    test("is off when the message reached no part", () => {
        expect(insertionPart(-1, 5)).toEqual({
            part: -1,
            events: ["0: port 0", "0: xg 03 00 0c 7f"]
        });
    });
});
