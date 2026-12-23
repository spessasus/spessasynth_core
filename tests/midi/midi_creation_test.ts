import { expect, test } from "vitest";
import { MIDIBuilder } from "../../src";
import { arrayToHexString } from "../../src/utils/other";

test("MIDIBuilder makes a MIDI file", () => {
    const midi = new MIDIBuilder({ format: 1 });
    midi.addTrack("TEST");
    midi.noteOn(0, 1, 0, 64, 120);
    midi.noteOff(200, 1, 0, 64);
    midi.flush();

    expect(arrayToHexString(new Uint8Array(midi.writeMIDI()))).toBe(
        [
            // Format 1, 2 tracks and 480 ticks in a beat
            "4D 54 68 64 00 00 00 06 00 01 00 02 01 E0",
            // The first track: "Untitled song", port 0, 120 BPM and the end
            "4D 54 72 6B 00 00 00 21",
            "00 FF 03 0D 55 6E 74 69 74 6C 65 64 20 73 6F 6E 67",
            "00 FF 21 01 00",
            "00 FF 51 03 07 A1 20",
            "00 FF 2F 00",
            // The second track: "TEST", port 0, the note with its end after 200 ticks and the end
            "4D 54 72 6B 00 00 00 1A",
            "00 FF 03 04 54 45 53 54",
            "00 FF 21 01 00",
            "00 90 40 78",
            "81 48 80 40 40",
            "00 FF 2F 00"
        ].join(" ")
    );
});
