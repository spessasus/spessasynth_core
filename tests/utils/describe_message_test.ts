import { expect, test } from "vitest";
import { MIDIUtils } from "../../src";
import { describeMessage, eventsOf } from "./describe_message";
import {
    addMarker,
    addNote,
    addPort,
    GM_ON,
    GS_RESET,
    midiFile,
    XG_ON
} from "./midi_file";

for (const [message, text] of [
    [[0x90, 60, 100], "note 60 ch0"],
    [[0x83, 60, 64], "note off 60 ch3"],
    [[0xa1, 60, 90], "poly pressure 60 ch1=90"],
    [[0xbf, 7, 50], "cc7 ch15=50"],
    [[0xc9, 25], "program ch9=25"],
    [[0xd0, 3], "pressure ch0=3"],
    [[0xe0, 0, 64], "pitch wheel ch0=8192"],
    [[0xf0, ...GM_ON], "GM on"],
    [[0xf0, ...GS_RESET], "GS reset"],
    [[0xf0, ...XG_ON], "XG on"],
    [[0xf0, ...MIDIUtils.gs(0x40, 0x11, 0x19, [90])], "gs 40 11 19 5a"],
    [[0xf0, ...MIDIUtils.xg(0x08, 0x00, 0x0b, [90])], "xg 08 00 0b 5a"],
    // Damaged ones and other devices
    [[0xb0, 7, 128], "b0 07 80"],
    [[0xc0, 1, 2], "c0 01 02"],
    [
        [0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 90, 0, 0xf7],
        "syx 41 10 42 12 40 11 19 5a 00 f7"
    ],
    [
        [0xf0, ...MIDIUtils.gs(0x40, 0x11, 0x19, [90], 0x11)],
        "syx 41 11 42 12 40 11 19 5a 3c f7"
    ],
    // The rest of a split System Exclusive
    [[0x64, 0xf7], "64 f7"]
] satisfies [number[], string][])
    test(text, () => {
        expect(describeMessage(message)).toBe(text);
    });

test("the events of a track have their ticks, note offs and other meta events are left out", () => {
    const midi = midiFile([0, 1], (m) => {
        addNote(m, 0, 480, 1, 0);
        m.systemExclusive(0, 2, GS_RESET);
        addMarker(m, 10, 2, "marker");
        addPort(m, 20, 2, 3);
        addNote(m, 20, 480, 2, 5);
    });
    expect(eventsOf(midi, 2)).toEqual([
        "0: port 1",
        "0: GS reset",
        "20: port 3",
        "20: note 60 ch5"
    ]);
});
