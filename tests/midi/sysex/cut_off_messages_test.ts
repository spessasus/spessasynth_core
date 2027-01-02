// Assertion tests for GS, XG and GM2 parameter messages that are cut off or end in a wrong way.
import { describe, expect, test } from "vitest";
import { MIDIUtils } from "../../../src";
import { GM2_ON, GS_RESET, XG_ON } from "../../utils/midi_file";
import { synthWith } from "../../utils/render_bank";

const KEY = 36;
const GS = [0x41, 0x10, 0x42, 0x12];
const XG = [0x43, 0x10, 0x4c];
const GS_DRUM_LEVEL = [...GS, 0x41, 0x02];
const GS_USER_DRUM_LEVEL = [...GS, 0x21, 0x02];
const XG_DRUM = [...XG, 0x30];
const DEVICE_CONTROL = [0x7f, 0x7f, 0x04];
// Global Parameter Control, up to the first byte of the slot
const GM2_EFFECT = [...DEVICE_CONTROL, 0x05, 0x01, 0x01, 0x01, 0x01];
const XG_MASTER_VOLUME = [0x00, 0x00, 0x04];

// The missing bytes would be read as F7 or from another place, and the synthesizer only has 128 keys
describe("a message is ignored:", () => {
    for (const [name, reset, message] of [
        ["GS drum setup, key 128", GS_RESET, [...GS_DRUM_LEVEL, 128, 100, 0]],
        ["GS drum setup, no key", GS_RESET, GS_DRUM_LEVEL],
        ["GS drum setup, no value", GS_RESET, [...GS_DRUM_LEVEL, KEY]],
        [
            "GS user drum set, key 128",
            GS_RESET,
            [...GS_USER_DRUM_LEVEL, 128, 100, 0]
        ],
        ["GS user drum set, no key", GS_RESET, GS_USER_DRUM_LEVEL],
        ["GS user drum set, no value", GS_RESET, [...GS_USER_DRUM_LEVEL, KEY]],
        ["GS reverb macro, no value", GS_RESET, [...GS, 0x40, 0x01, 0x30]],
        ["GS chorus macro, no value", GS_RESET, [...GS, 0x40, 0x01, 0x38]],
        ["GS delay macro, no value", GS_RESET, [...GS, 0x40, 0x01, 0x50]],
        ["master volume, no value", GM2_ON, [...DEVICE_CONTROL, 0x01]],
        ["master volume, one byte", GM2_ON, [...DEVICE_CONTROL, 0x01, 0]],
        ["master balance, no value", GM2_ON, [...DEVICE_CONTROL, 0x02]],
        ["master balance, one byte", GM2_ON, [...DEVICE_CONTROL, 0x02, 0]],
        ["master fine tuning, no value", GM2_ON, [...DEVICE_CONTROL, 0x03]],
        ["master fine tuning, one byte", GM2_ON, [...DEVICE_CONTROL, 0x03, 0]],
        ["master coarse tuning, no value", GM2_ON, [...DEVICE_CONTROL, 0x04]],
        [
            "master coarse tuning, one byte",
            GM2_ON,
            [...DEVICE_CONTROL, 0x04, 0]
        ],
        ["GM2 reverb type, no value", GM2_ON, [...GM2_EFFECT, 0x01, 0x00]],
        ["GM2 reverb time, no value", GM2_ON, [...GM2_EFFECT, 0x01, 0x01]],
        ["GM2 chorus type, no value", GM2_ON, [...GM2_EFFECT, 0x02, 0x00]],
        ["GM2 chorus rate, no value", GM2_ON, [...GM2_EFFECT, 0x02, 0x01]],
        ["XG drum setup, key 128", XG_ON, [...XG_DRUM, 128, 0x02, 100]],
        ["XG drum setup, no value", XG_ON, [...XG_DRUM, KEY, 0x02]],
        ["XG master volume, no value", XG_ON, [...XG, ...XG_MASTER_VOLUME]],
        // The device should answer with the value
        ["XG parameter request", XG_ON, [0x43, 0x30, 0x4c, ...XG_MASTER_VOLUME]]
    ] satisfies [string, number[], number[]][])
        for (const bytes of [message, [...message, 0xf7]])
            test(`${name}${bytes.at(-1) === 0xf7 ? " and F7" : ""}`, () => {
                const synth = synthWith();
                synth.systemExclusive(reset);
                const before = synth.getSnapshot();
                synth.systemExclusive(bytes);
                expect(synth.getSnapshot()).toEqual(before);
                expect(MIDIUtils.analyzeSysEx(bytes)).toMatchObject([
                    { type: "Other With Data" }
                ]);
            });
});

// Testcase: CANADA[1].mid
test("a GS scale tuning without a value doesn't take its checksum for one", () => {
    const syx = [...GS, 0x40, 0x18, 0x44, 0x11, 0xf7];
    expect(MIDIUtils.analyzeSysEx(syx)).toMatchObject([
        { type: "Other With Data" }
    ]);
});

// Real files have them
describe("a message still sets its value with", () => {
    const volume = [...GS, 0x40, 0x00, 0x04, 100];
    for (const [name, end] of [
        ["a checksum above 127", [0xbc, 0xf7]],
        ["a wrong checksum", [0x01, 0xf7]],
        ["two F7 bytes", [0x3c, 0xf7, 0xf7]],
        ["the next message instead of F7", [0x3c, 0xf0, 0x41]]
    ] as const)
        test(name, () => {
            const synth = synthWith();
            synth.systemExclusive([...volume, ...end]);
            expect(synth.midiParameters.volume).toBeCloseTo(100 / 127, 9);
        });
});
