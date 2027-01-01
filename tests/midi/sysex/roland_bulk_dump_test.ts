// Assertion tests for the Roland GS bulk dumps (41 dev 42 12 48/49/58/59 bb cc nibbles... sum).
// A packet gives the joined results of the real time messages it stands for, from the same port.
// Group B SYSTEM/PATCH (58) stands for the block B messages (50). Group B DRUM SETUP (59) is not read.
// The checksum isn't checked, it only marks the end of the data.
// A malformed packet, or one with a byte that can't be read, is one Other With Data and nothing of it applies.
import { describe, expect, test } from "vitest";
import {
    MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SongLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { splitGSBulkDump } from "../../../src/midi/midi_tools/roland_bulk_dump";

SpessaLog.setLogLevel(false, false, false);

const OTHER_WITH_DATA = [{ type: "Other With Data" }];

// A GS data set without F0, with its checksum and F7
function gs(a1: number, a2: number, a3: number, ...data: number[]) {
    const sum = [a1, a2, a3, ...data].reduce((a, b) => a + b, 0);
    return [
        0x41,
        0x10,
        0x42,
        0x12,
        a1,
        a2,
        a3,
        ...data,
        (0x80 - (sum & 0x7f)) & 0x7f,
        0xf7
    ];
}

// A packet of decoded bytes, nibblized as the real dumps are, starting at a decoded offset
function packet(block: number, offset: number, decoded: number[]) {
    const nibbleOffset = offset * 2;
    const data = decoded.flatMap((b) => [b >> 4, b & 0xf]);
    return gs(block, nibbleOffset >> 7, nibbleOffset & 0x7f, ...data);
}

// Splits a whole decoded block into packets of 64 decoded bytes
function makePackets(block: number, decoded: number[]) {
    const packets = new Array<number[]>();
    for (let start = 0; start < decoded.length; start += 64)
        packets.push(packet(block, start, decoded.slice(start, start + 64)));
    return packets;
}

const joined = (singles: number[][], port: number) =>
    singles.flatMap((s) => MIDIUtils.analyzeSysEx(s, port));

// The first 0x38 bytes of the part record of block 1 (part 1, channel 1), which hold everything up to the fine tune LSB
const PART_ONE = 0x48 + 0x70;
const RECORD = new Array<number>(0x38).fill(0x40);
RECORD[0x00] = 8; // Bank
RECORD[0x01] = 76; // Program
RECORD[0x02] = 0xff & ~0x40; // Rx flags: bend off
RECORD[0x03] = 0xff & ~0x01; // Rx flags: RPN off
RECORD[0x04] = 0x00; // Rx channel 1
RECORD[0x05] = 0x81; // Poly, assign mode 1, no rhythm
RECORD[0x07] = 0x80; // Pitch offset fine, centered
RECORD[0x08] = 90; // Level
RECORD[0x0c] = 0x00; // Key range low
RECORD[0x0d] = 0x7f; // Key range high
RECORD[0x0e] = 0x00; // Chorus send
RECORD[0x0f] = 0x28; // Reverb send
RECORD[0x18] = 0x00; // Rx bank select MSB and LSB on (the bits are inverted)
RECORD[0x19] = 0x00; // Delay send
RECORD[0x1a] = 0xc2; // Scale tuning C with the undocumented flag in bit 7
RECORD[0x26] = 0x10; // CC1 controller number
RECORD[0x27] = 0x11; // CC2 controller number
RECORD[0x2b] = 0x01; // Fine tune MSB (signed, + 0x40)
RECORD[0x2f] = 0x0a; // Modulation LFO1 pitch depth
RECORD[0x30] = 0x00;
RECORD[0x31] = 0x00;
RECORD[0x33] = 0x00;
RECORD[0x34] = 0x42; // Bend pitch control
RECORD[0x37] = 0x05; // Fine tune LSB

// The real time messages of the record, in the packet's order, for block A (40) or B (50)
function recordSingles(a1: number) {
    const a2 = 0x11;
    const r = RECORD;
    const singles = new Array<number[]>();
    const bits = (value: number, addresses: number[], invert = false) => {
        for (const [bit, a3] of addresses.entries())
            singles.push(
                gs(a1, a2, a3, ((value >> bit) & 1) ^ (invert ? 1 : 0))
            );
    };
    bits(r[0x02], [0x12, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x0a]);
    bits(r[0x03], [0x09, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11]);
    singles.push(
        gs(a1, a2, 0x02, r[0x04]),
        gs(a1, a2, 0x13, 1),
        gs(a1, a2, 0x14, 1),
        gs(a1, a2, 0x15, 0),
        gs(a1, a2, 0x16, r[0x06]),
        gs(a1, a2, 0x17, 0x08, 0x00),
        gs(a1, a2, 0x19, r[0x08]),
        gs(a1, a2, 0x1c, r[0x09]),
        gs(a1, a2, 0x1a, r[0x0a]),
        gs(a1, a2, 0x1b, r[0x0b]),
        gs(a1, a2, 0x1d, r[0x0c]),
        gs(a1, a2, 0x1e, r[0x0d]),
        gs(a1, a2, 0x21, r[0x0e]),
        gs(a1, a2, 0x22, r[0x0f])
    );
    for (let i = 0; i < 8; i++) singles.push(gs(a1, a2, 0x30 + i, r[0x10 + i]));
    bits(r[0x18], [0x23, 0x24], true);
    singles.push(
        gs(a1, a2, 0x2c, r[0x19]),
        gs(a1, a2, 0x40, 0x42, ...r.slice(0x1b, 0x26)),
        gs(a1, a2, 0x1f, r[0x26]),
        gs(a1, a2, 0x20, r[0x27])
    );
    for (let i = 0; i < 3; i++) singles.push(gs(a1, 0x21, i, r[0x28 + i]));
    singles.push(gs(a1, a2, 0x2a, 0x41, 0x05));
    for (let i = 0; i < 8; i++)
        singles.push(gs(a1, 0x21, 0x03 + i, r[0x2c + i]));
    for (let i = 0; i < 3; i++)
        singles.push(gs(a1, 0x21, 0x10 + i, r[0x34 + i]));
    // Bank and program last
    singles.push(gs(a1, a2, 0x00, r[0x00], r[0x01]));
    return singles;
}

const recordPacket = (block = 0x48) => packet(block, PART_ONE, RECORD);

describe("a group A packet (48)", () => {
    test("splits into the real time messages", () => {
        expect(splitGSBulkDump(recordPacket())).toEqual(recordSingles(0x40));
    });

    for (const port of [0, 1]) {
        test(`from port ${port} gives the results of its real time messages`, () => {
            const results = MIDIUtils.analyzeSysEx(recordPacket(), port);
            expect(results).toEqual(joined(recordSingles(0x40), port));
            expect(results).toContainEqual(
                expect.objectContaining({
                    type: "Program Change",
                    part: port * 16,
                    value: 76
                })
            );
        });
    }

    const results = MIDIUtils.analyzeSysEx(recordPacket());

    test("has the program change as the last result", () => {
        expect(results.at(-1)?.type).toBe("Program Change");
    });

    test("drops the bit 7 flag of the scale tuning (C is +2)", () => {
        expect(results).toContainEqual(
            expect.objectContaining({ type: "Scale Tuning", note: 0, value: 2 })
        );
    });

    test("has the fine tune 41 05", () => {
        expect(results).toContainEqual(
            expect.objectContaining({
                type: "Channel MIDI Param",
                parameter: "fineTune",
                value: ((0x41 << 7) + 0x05 - 8192) / 81.92
            })
        );
    });

    for (const [name, parameter, on] of [
        ["p02 bit 6 is Rx pitch bend off", "rxPitchBend", 0],
        ["p03 bit 0 is Rx RPN off", "rxRPN", 0],
        ["p02 bit 0 is Rx soft on", "rxSoft", 1]
    ] as const) {
        test(name, () => {
            expect(results).toContainEqual(
                expect.objectContaining({
                    type: "Unsupported Param",
                    parameter,
                    data: [on]
                })
            );
        });
    }

    test("the common packet sets the master volume", () => {
        expect(
            MIDIUtils.analyzeSysEx(
                packet(0x48, 0, new Array<number>(0x40).fill(0x40))
            )
        ).toContainEqual(
            expect.objectContaining({
                type: "Global MIDI Param",
                parameter: "volume",
                value: 0x40 / 127
            })
        );
    });
});

describe("a group B packet (58)", () => {
    test("splits into the block B messages (50)", () => {
        expect(splitGSBulkDump(recordPacket(0x58))).toEqual(
            recordSingles(0x50)
        );
    });

    // The other port of the sender's pair
    for (const [port, channel] of [
        [0, 16],
        [1, 0],
        [5, 64]
    ]) {
        test(`from port ${port} reaches channel ${channel}, like the block B messages`, () => {
            const results = MIDIUtils.analyzeSysEx(recordPacket(0x58), port);
            expect(results).toEqual(joined(recordSingles(0x50), port));
            expect(results).toContainEqual(
                expect.objectContaining({
                    type: "Program Change",
                    part: channel,
                    value: 76
                })
            );
        });
    }

    test("from port 2 reaches nothing, like the block B messages", () => {
        expect(MIDIUtils.analyzeSysEx(recordPacket(0x58), 2)).toMatchObject(
            OTHER_WITH_DATA
        );
    });

    // The extension header of group B too
    test("the common block is left out", () => {
        expect(
            MIDIUtils.analyzeSysEx(
                packet(0x58, 0, new Array<number>(0x40).fill(0x40))
            )
        ).toMatchObject(OTHER_WITH_DATA);
    });

    test("the synth plays it on the parts of the other port", () => {
        const synth = new SpessaSynthProcessor(44_100, {
            eventsEnabled: false
        });
        while (synth.midiChannels.length < 32) synth.createMIDIChannel();
        const programs = () =>
            [0, 16].map((c) => synth.midiChannels[c].patch.program);
        synth.systemExclusive(recordPacket(0x58));
        expect(programs()).toEqual([0, 76]);
        synth.systemExclusive(recordPacket(0x58), { port: 1 });
        expect(programs()).toEqual([76, 76]);
    });
});

describe("malformed packets", () => {
    const good = recordPacket();
    const goodResults = MIDIUtils.analyzeSysEx(good);
    const badLevel = [...RECORD];
    badLevel[0x08] = 0x80;

    // One with a byte that can't be read too
    for (const [name, syx] of [
        ["cut off before the checksum", [...good.slice(0, -3), 0xf7]],
        ["a nibble above 0F", gs(0x48, 0x02, 0x70, 0x10, 0x00)],
        ["an odd nibble count", gs(0x48, 0x02, 0x70, 0x00, 0x00, 0x00)],
        ["an odd nibble offset", gs(0x48, 0x02, 0x71, 0x00, 0x00)],
        ["group C (68)", packet(0x68, PART_ONE, RECORD)],
        ["a level of 0x80", packet(0x48, PART_ONE, badLevel)],
        // Starts on the program of part 1 (48 02 72), without its bank
        [
            "starting on a covered byte",
            packet(0x48, PART_ONE + 1, RECORD.slice(1))
        ],
        ["a cut bank and program", packet(0x48, PART_ONE, RECORD.slice(0, 1))],
        ["a cut fine tune", packet(0x48, PART_ONE, RECORD.slice(0, 0x30))],
        ["a cut master tune", packet(0x48, 0x00, [0x04])],
        ["a cut patch name", packet(0x48, 0x08, [0x41, 0x42])],
        ["a cut drum map name", packet(0x49, 14 * 64, [0x41, 0x42])],
        ["group B drum setup (59)", packet(0x59, 0x00, [0x40, 0x40])],
        ["group B raw delay plane", gs(0x59, 0x0f, 0x00, 0x10, 0x20)]
    ] as const) {
        test(`${name}: one Other With Data`, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toMatchObject(
                OTHER_WITH_DATA
            );
        });
    }

    test("the program in a packet that can't be read is not applied", () => {
        const synth = new SpessaSynthProcessor(44_100, {
            eventsEnabled: false
        });
        synth.systemExclusive(packet(0x48, PART_ONE, badLevel));
        expect(synth.midiChannels[0].patch.program).toBe(0);
    });

    // A file can write two F7 bytes
    for (const [name, syx] of [
        [
            "a wrong checksum",
            good.map((b, i) => (i === good.length - 2 ? (b + 1) & 0x7f : b))
        ],
        ["no F7", good.slice(0, -1)],
        ["two F7 bytes", [...good, 0xf7]]
    ] as const) {
        test(`${name}: read like the good packet`, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toEqual(goodResults);
        });
    }

    // Its last byte is taken as the checksum, the bytes before it are data.
    // Here 32 nibbles stay, the first 16 bytes of the record
    test("a packet cut off with no F7 reads like a shorter packet", () => {
        const cut = MIDIUtils.analyzeSysEx(good.slice(0, 40));
        expect(cut).not.toMatchObject(OTHER_WITH_DATA);
        expect(cut).toEqual(
            MIDIUtils.analyzeSysEx(packet(0x48, PART_ONE, RECORD.slice(0, 16)))
        );
    });
});

// Among them the SC-55 reverb send to chorus as an Unsupported Param of the sender's port
test("every byte of a real common packet decodes (48 00 00, sent by an SC-88Pro, verified on 88emu)", () => {
    const common = [
        0x41, 0x10, 0x42, 0x12, 0x48, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x07,
        0x0f, 0x00, 0x00, 0x04, 0x02, 0x04, 0x00, 0x04, 0x00, 0x00, 0x00, 0x02,
        0x0d, 0x02, 0x00, 0x05, 0x03, 0x04, 0x0f, 0x05, 0x05, 0x04, 0x0e, 0x04,
        0x04, 0x02, 0x00, 0x04, 0x03, 0x06, 0x01, 0x06, 0x0e, 0x07, 0x06, 0x06,
        0x01, 0x07, 0x03, 0x02, 0x00, 0x02, 0x0d, 0x00, 0x02, 0x00, 0x06, 0x00,
        0x02, 0x00, 0x02, 0x00, 0x02, 0x00, 0x02, 0x00, 0x02, 0x00, 0x02, 0x00,
        0x02, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x04, 0x00,
        0x00, 0x04, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x02, 0x00, 0x00, 0x04, 0x00, 0x00, 0x08, 0x05, 0x00, 0x00, 0x03, 0x01,
        0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x01, 0x00,
        0x01, 0x00, 0x01, 0x22, 0xf7
    ];
    const results = MIDIUtils.analyzeSysEx(common);
    expect(results.length).toBeGreaterThan(20);
    expect(results).toContainEqual(
        expect.objectContaining({
            type: "Unsupported Param",
            parameter: "reverbSendToChorus",
            devicePort: 0,
            data: [0]
        })
    );
    expect(results).toEqual(joined(splitGSBulkDump(common) ?? [], 0));
});

test("the synth plays the whole SYSTEM/PATCH block", () => {
    const system = new Array<number>(0x7_48).fill(0);
    system[0x00] = 0x04;
    system[0x01] = 0x00;
    system[0x02] = 64;
    system[0x05] = 0x40;
    system[0x06] = 0x40;
    system[0x48 + 0x05] = 0x30;
    for (const [i, value] of RECORD.entries()) system[PART_ONE + i] = value;
    const packets = makePackets(0x48, system);
    expect(packets).toHaveLength(30);
    for (const p of packets)
        expect(MIDIUtils.analyzeSysEx(p)).not.toMatchObject(OTHER_WITH_DATA);
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    for (const p of packets) synth.systemExclusive(p);
    expect(synth.midiParameters.volume).toBeNear(64 / 127, 1e-9);
    const [part1] = synth.midiChannels;
    expect(part1).toMatchObject({
        patch: { program: 76, isGMGSDrum: false },
        midiParameters: { polyMode: true }
    });
    expect(part1.midiControllers[MIDIControllers.mainVolume] >> 7).toBe(90);
    // Part 10 is MAP1 rhythm
    expect(synth.midiChannels[9].midiParameters.drumMap).toBe(1);
});

describe("DRUM SETUP (49)", () => {
    test("the nibblized planes", () => {
        const drums = new Array<number>(0x8_00).fill(0);
        drums[2 * 64 + 36] = 100;
        // MAP2 plane C (receive note flags) key 3: note on (bit 4), note off (bit 0) and the internal bit 3
        drums[0x4_00 + 12 * 64 + 3] = 0x19;
        const packets = makePackets(0x49, drums);
        expect(packets).toHaveLength(32);
        for (const p of packets)
            expect(MIDIUtils.analyzeSysEx(p)).not.toMatchObject(
                OTHER_WITH_DATA
            );
        const messages = packets.flatMap((p) => splitGSBulkDump(p) ?? []);
        // MAP1 level of key 36
        expect(messages).toContainEqual(gs(0x41, 0x02, 36, 100));
        // MAP2 Rx note on and off of key 3
        expect(messages).toContainEqual(gs(0x41, 0x18, 3, 1));
        expect(messages).toContainEqual(gs(0x41, 0x17, 3, 1));
    });

    test("the raw delay plane", () => {
        const delay = new Array<number>(128).fill(0);
        delay[100] = 90;
        const raw = gs(0x49, 0x1f, 0x00, ...delay);
        const singles = delay.map((v, key) => gs(0x41, 0x19, key, v));
        expect(splitGSBulkDump(raw)).toEqual(singles);
        expect(MIDIUtils.analyzeSysEx(raw)).toEqual(joined(singles, 0));
    });
});

// A full dump sends group A's DRUM SETUP and then group B's (49 then 59, as the units do, verified on 88emu).
// Group B's default maps must not overwrite group A's edits, as the synth's maps have no port
test("49 then 59: group A's MAP1 edit of key 36 stays", () => {
    const edited = new Array<number>(0x8_00).fill(0x7f);
    edited[2 * 64 + 36] = 100;
    const defaults = new Array<number>(0x8_00).fill(0x7f);
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    synth.systemExclusive(MIDIUtils.reset(0, "gs").data);
    synth.systemExclusive(gs(0x40, 0x1a, 0x15, 0x01));
    for (const p of makePackets(0x49, edited)) synth.systemExclusive(p);
    const { drumParams } = synth.midiChannels[10];
    const afterA = structuredClone(drumParams);
    for (const p of makePackets(0x59, defaults)) synth.systemExclusive(p);
    expect(drumParams).toEqual(afterA);
    expect(drumParams[36]).not.toEqual(drumParams[35]);
});

describe("USER DRUM SET (29)", () => {
    const flags = gs(0x29, 0x06, 0x00, ...new Array<number>(16).fill(0x19));

    test("flags 19: Rx note off and on are both on", () => {
        const results = MIDIUtils.analyzeSysEx(flags);
        expect(results).toHaveLength(32);
        expect(
            results.filter(
                (r) => r.type !== "User Drum Setup" || r.value !== true
            )
        ).toHaveLength(0);
    });

    for (const [name, syx] of [
        [
            "a bad checksum",
            flags.map((b, i) => (i === flags.length - 2 ? (b + 1) & 0x7f : b))
        ],
        ["no F7", flags.slice(0, -1)],
        ["two F7 bytes", [...flags, 0xf7]]
    ] as const) {
        test(`${name}: read like the good packet`, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toEqual(
                MIDIUtils.analyzeSysEx(flags)
            );
        });
    }

    test("cut off without F7: the four keys before the last byte", () => {
        expect(MIDIUtils.analyzeSysEx(flags.slice(0, 12))).toHaveLength(8);
    });

    // It has no checksum byte
    test("cut before the data: Other With Data", () => {
        expect(MIDIUtils.analyzeSysEx(flags.slice(0, 7))).toMatchObject(
            OTHER_WITH_DATA
        );
    });
});

// It answers to its device ID byte like a data set
test("a synth with device ID 0x11 ignores a dump of device 10", () => {
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    synth.setSystemParameter("deviceID", 0x11);
    synth.systemExclusive(recordPacket());
    expect(synth.midiChannels[0].patch.program).toBe(0);
});

test("the state tracker takes a group B dump on a track of port B like its 50 messages there", () => {
    const trackParts = (messages: number[][]) => {
        const midi = new MIDIBuilder({ name: "dump on port B", format: 1 });
        midi.addTrack("A", 0);
        midi.noteOn(0, 1, 0, 60, 100);
        midi.noteOff(480, 1, 0, 60);
        midi.addTrack("B", 1);
        midi.tracks[2].pushEvents([MIDIUtils.reset(0, "gs")]);
        for (const syx of messages) midi.systemExclusive(10, 2, syx);
        midi.noteOn(20, 2, 0, 60, 100);
        midi.noteOff(480, 2, 0, 60);
        midi.flush();
        const parsed = SongLoader.fromArrayBuffer(midi.writeMIDI());
        const tracker = new MIDIStateTracker(parsed);
        parsed.iterate((e, track) => tracker.process(e, track));
        return tracker.parts;
    };
    const fromDump = trackParts([recordPacket(0x58)]);
    const fromSingles = trackParts(recordSingles(0x50));
    expect(fromDump).toEqual(fromSingles);
    // Group B from port B reaches channel 1
    expect(fromDump[0].patch.program).toBe(76);
    expect(fromDump[16].patch.program).toBe(0);
});
