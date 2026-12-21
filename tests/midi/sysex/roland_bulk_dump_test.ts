// Assertion tests for the Roland GS bulk dumps (41 dev 42 12 48/49/58/59 bb cc nibbles... sum).
// A packet gives the joined results of the real time messages it stands for, from the same port.
// Group B SYSTEM/PATCH (58) stands for the block B messages (50). Group B DRUM SETUP (59) is not read.
// The checksum isn't checked, it only marks the end of the data.
// A malformed packet, or one with a byte that can't be read, is one Other With Data and nothing of it applies.
// Usage: npx tsx tests/midi/sysex/roland_bulk_dump_test.ts
import {
    type AnalyzedMessage,
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { splitGSBulkDump } from "../../../src/midi/midi_tools/roland_bulk_dump";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

const otherWithData = (results: AnalyzedMessage.SysEx[]) =>
    results.length === 1 && results[0].type === "Other With Data";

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
const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);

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

// 1. A group A packet gives the results of its real time messages, from port 0 and from port 1
{
    const split = splitGSBulkDump(recordPacket());
    check(
        "group A: the packet splits into the real time messages",
        same(split, recordSingles(0x40)),
        JSON.stringify(split?.length)
    );
    for (const port of [0, 1]) {
        const results = MIDIUtils.analyzeSysEx(recordPacket(), port);
        check(
            `group A from port ${port}: same results as the single messages`,
            same(results, joined(recordSingles(0x40), port))
        );
        check(
            `group A from port ${port}: program 76 on channel ${port * 16}`,
            results.some(
                (r) =>
                    r.type === "Program Change" &&
                    r.part === port * 16 &&
                    r.value === 76
            )
        );
    }
    const results = MIDIUtils.analyzeSysEx(recordPacket());
    check(
        "group A: the program change is the last result",
        results.at(-1)?.type === "Program Change"
    );
    check(
        "group A: scale tuning drops the bit 7 flag (C is +2)",
        results.some(
            (r) => r.type === "Scale Tuning" && r.note === 0 && r.value === 2
        )
    );
    check(
        "group A: fine tune 41 05",
        results.some(
            (r) =>
                r.type === "Channel MIDI Param" &&
                r.parameter === "fineTune" &&
                r.value === ((0x41 << 7) + 0x05 - 8192) / 81.92
        )
    );
    check(
        "group A: p02 bit 6 is Rx pitch bend off",
        results.some(
            (r) =>
                r.type === "Ignored Param" &&
                r.parameter === "rxPitchBend" &&
                r.data[0] === 0
        )
    );
    check(
        "group A: p03 bit 0 is Rx RPN off",
        results.some(
            (r) =>
                r.type === "Ignored Param" &&
                r.parameter === "rxRPN" &&
                r.data[0] === 0
        )
    );
    check(
        "group A: p02 bit 0 is Rx soft on",
        results.some(
            (r) =>
                r.type === "Ignored Param" &&
                r.parameter === "rxSoft" &&
                r.data[0] === 1
        )
    );
}

// 2. Group B (58) reaches the other port of the sender's pair, like the block B messages (50) from the same port
{
    check(
        "group B: the packet splits into block B messages",
        same(splitGSBulkDump(recordPacket(0x58)), recordSingles(0x50))
    );
    for (const [port, channel] of [
        [0, 16],
        [1, 0],
        [5, 64]
    ]) {
        const results = MIDIUtils.analyzeSysEx(recordPacket(0x58), port);
        check(
            `group B from port ${port}: same results as the 50 messages`,
            same(results, joined(recordSingles(0x50), port))
        );
        check(
            `group B from port ${port}: program 76 on channel ${channel}`,
            results.some(
                (r) =>
                    r.type === "Program Change" &&
                    r.part === channel &&
                    r.value === 76
            )
        );
    }
    check(
        "group B from port 2: reaches nothing, like the 50 messages",
        otherWithData(MIDIUtils.analyzeSysEx(recordPacket(0x58), 2))
    );
    // The common block and the extension header of group B are left out
    check(
        "group B: the common packet gives Other With Data",
        otherWithData(
            MIDIUtils.analyzeSysEx(
                packet(0x58, 0, new Array<number>(0x40).fill(0x40))
            )
        )
    );
    check(
        "group A: the common packet sets the master volume",
        MIDIUtils.analyzeSysEx(
            packet(0x48, 0, new Array<number>(0x40).fill(0x40))
        ).some(
            (r) =>
                r.type === "Global MIDI Param" &&
                r.parameter === "volume" &&
                r.value === 0x40 / 127
        )
    );
    // The synth plays the group B dump on the parts of the other port
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    while (synth.midiChannels.length < 32) synth.createMIDIChannel();
    synth.systemExclusive(recordPacket(0x58));
    check(
        "synth: group B from port 0 sets channel 17 to program 76",
        synth.midiChannels[16].patch.program === 76 &&
            synth.midiChannels[0].patch.program === 0
    );
    synth.systemExclusive(recordPacket(0x58), { port: 1 });
    check(
        "synth: group B from port 1 sets channel 1 to program 76",
        synth.midiChannels[0].patch.program === 76
    );
}

// 3. Malformed packets and packets with a byte that can't be read: one Other With Data
{
    const good = recordPacket();
    const badLevel = [...RECORD];
    badLevel[0x08] = 0x80;
    const cases: [string, number[]][] = [
        ["cut off before the checksum", [...good.slice(0, -3), 0xf7]],
        ["a nibble above 0F", gs(0x48, 0x02, 0x70, 0x10, 0x00)],
        ["an odd nibble count", gs(0x48, 0x02, 0x70, 0x00, 0x00, 0x00)],
        ["an odd nibble offset", gs(0x48, 0x02, 0x71, 0x00, 0x00)],
        ["group C (68)", packet(0x68, PART_ONE, RECORD)],
        ["a level of 0x80", packet(0x48, PART_ONE, badLevel)],
        // Starts on the program of part 1, without its bank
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
    ];
    for (const [name, syx] of cases) {
        const results = MIDIUtils.analyzeSysEx(syx);
        check(
            `malformed, ${name}: Other With Data`,
            otherWithData(results),
            JSON.stringify(results).slice(0, 200)
        );
    }
    // The checksum isn't checked, a packet with a wrong one gives the same results as the good one
    const badChecksum = good.map((b, i) =>
        i === good.length - 2 ? (b + 1) & 0x7f : b
    );
    check(
        "bad checksum: same results as the good packet",
        JSON.stringify(MIDIUtils.analyzeSysEx(badChecksum)) ===
            JSON.stringify(MIDIUtils.analyzeSysEx(good)) &&
            !otherWithData(MIDIUtils.analyzeSysEx(good))
    );
    // Without the checksum test, a packet cut off with no F7 reads like a shorter packet: its last byte is taken as
    // The checksum, the bytes before it are data. Here 32 nibbles stay, the first 16 bytes of the record
    const cut = MIDIUtils.analyzeSysEx(good.slice(0, 40));
    check(
        "cut off without F7: same results as a packet of the first 16 bytes",
        !otherWithData(cut) &&
            JSON.stringify(cut) ===
                JSON.stringify(
                    MIDIUtils.analyzeSysEx(
                        packet(0x48, PART_ONE, RECORD.slice(0, 16))
                    )
                ),
        JSON.stringify(cut).slice(0, 200)
    );
    // The program in a packet that can't be read is not applied
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    synth.systemExclusive(packet(0x48, PART_ONE, badLevel));
    check(
        "a packet with a level of 0x80: the program is not applied",
        synth.midiChannels[0].patch.program === 0
    );
    check(
        "the hand-made 48 02 72 packet starts on the program of part 1",
        same(packet(0x48, PART_ONE + 1, [0]).slice(4, 7), [0x48, 0x02, 0x72])
    );
    // A packet without F7 but with a good checksum is read
    check(
        "no F7: decoded",
        same(
            MIDIUtils.analyzeSysEx(good.slice(0, -1)),
            MIDIUtils.analyzeSysEx(good)
        )
    );
    // A file can write two F7 bytes
    check(
        "two F7 bytes: decoded",
        same(
            MIDIUtils.analyzeSysEx([...good, 0xf7]),
            MIDIUtils.analyzeSysEx(good)
        )
    );
}

// 3b. A real common packet (48 00 00, sent by an SC-88Pro, verified on 88emu): every byte decodes,
// Among them the SC-55 reverb send to chorus as an Ignored Param of the sender's port
{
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
    check(
        "real common packet: decoded",
        !otherWithData(results) && results.length > 20,
        JSON.stringify(results).slice(0, 200)
    );
    check(
        "real common packet: the reverb send to chorus is an Ignored Param",
        results.some(
            (r) =>
                r.type === "Ignored Param" &&
                r.parameter === "reverbSendToChorus" &&
                "devicePort" in r &&
                r.devicePort === 0 &&
                r.data[0] === 0
        )
    );
    check(
        "real common packet: the same results as its single messages",
        same(results, joined(splitGSBulkDump(common) ?? [], 0))
    );
}

// 4. The whole SYSTEM/PATCH block played by the synth: master volume 64, part 10 is MAP1 rhythm.
// Part 1 is melodic with program 76 and level 90
{
    const system = new Array<number>(0x7_48).fill(0);
    system[0x00] = 0x04;
    system[0x01] = 0x00;
    system[0x02] = 64;
    system[0x05] = 0x40;
    system[0x06] = 0x40;
    system[0x48 + 0x05] = 0x30;
    for (const [i, value] of RECORD.entries()) system[PART_ONE + i] = value;
    const packets = makePackets(0x48, system);
    check("system block is 30 packets", packets.length === 30);
    check(
        "no packet of the block is Other With Data",
        packets.every((p) => !otherWithData(MIDIUtils.analyzeSysEx(p)))
    );
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    for (const p of packets) synth.systemExclusive(p);
    check(
        "synth: master volume 64",
        Math.abs(synth.midiParameters.volume - 64 / 127) < 1e-9
    );
    const channel = synth.midiChannels[0];
    check("synth: part 1 program 76", channel.patch.program === 76);
    check(
        "synth: part 1 level 90",
        channel.midiControllers[MIDIControllers.mainVolume] >> 7 === 90
    );
    check("synth: part 1 poly", channel.midiParameters.polyMode);
    check(
        "synth: part 10 is MAP1 rhythm",
        synth.midiChannels[9].midiParameters.drumMap === 1
    );
}

// 5. DRUM SETUP: the nibblized planes and the raw delay plane
{
    const drums = new Array<number>(0x8_00).fill(0);
    drums[2 * 64 + 36] = 100;
    // MAP2 plane C (receive note flags) key 3: note on (bit 4), note off (bit 0) and the internal bit 3
    drums[0x4_00 + 12 * 64 + 3] = 0x19;
    const drumPackets = makePackets(0x49, drums);
    check("drum block is 32 packets", drumPackets.length === 32);
    const messages = drumPackets.flatMap((p) => splitGSBulkDump(p) ?? []);
    const has = (a2: number, a3: number, value: number) =>
        messages.some(
            (m) => m[4] === 0x41 && m[5] === a2 && m[6] === a3 && m[7] === value
        );
    check("MAP1 level of key 36 is 41 02 24 = 100", has(0x02, 36, 100));
    check("MAP2 Rx note on of key 3 is 41 18 03 = 1", has(0x18, 3, 1));
    check("MAP2 Rx note off of key 3 is 41 17 03 = 1", has(0x17, 3, 1));
    check(
        "no drum packet is Other With Data",
        drumPackets.every((p) => !otherWithData(MIDIUtils.analyzeSysEx(p)))
    );

    const delay = new Array<number>(128).fill(0);
    delay[100] = 90;
    const raw = gs(0x49, 0x1f, 0x00, ...delay);
    const delayMessages = splitGSBulkDump(raw) ?? [];
    check("raw delay plane gives 128 messages", delayMessages.length === 128);
    check(
        "MAP2 delay send of key 100 is 41 19 64 = 90",
        delayMessages.some((m) => m[5] === 0x19 && m[6] === 100 && m[7] === 90)
    );
    check(
        "raw delay plane: the same results as its single messages",
        same(
            MIDIUtils.analyzeSysEx(raw),
            joined(
                delay.map((v, key) => gs(0x41, 0x19, key, v)),
                0
            )
        )
    );
}

// 5b. A full dump sends group A's DRUM SETUP and then group B's (49 then 59, as the units do, verified on 88emu).
// Group B's default maps must not overwrite group A's edits, as the synth's maps have no port
{
    const edited = new Array<number>(0x8_00).fill(0x7f);
    edited[2 * 64 + 36] = 100;
    const defaults = new Array<number>(0x8_00).fill(0x7f);
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    synth.systemExclusive(MIDIUtils.reset(0, "gs").data);
    synth.systemExclusive(gs(0x40, 0x1a, 0x15, 0x01));
    for (const p of makePackets(0x49, edited)) synth.systemExclusive(p);
    const afterA = JSON.stringify(synth.midiChannels[10].drumParams);
    for (const p of makePackets(0x59, defaults)) synth.systemExclusive(p);
    const afterB = JSON.stringify(synth.midiChannels[10].drumParams);
    check(
        "49 then 59: group A's MAP1 edit of key 36 stays",
        afterA === afterB &&
            JSON.stringify(synth.midiChannels[10].drumParams[36]) !==
                JSON.stringify(synth.midiChannels[10].drumParams[35])
    );
}

// 6. USER DRUM SET (29): a good packet is read, also without F7 or with a bad checksum.
// A packet cut off with no F7 reads like a shorter one, a packet with no checksum byte is Other With Data
{
    const flags = gs(0x29, 0x06, 0x00, ...new Array<number>(16).fill(0x19));
    const results = MIDIUtils.analyzeSysEx(flags);
    check(
        "user drum flags 19: Rx note off and on are both on",
        results.length === 32 &&
            results.every(
                (r) => r.type === "User Drum Setup" && r.value === true
            )
    );
    check(
        "user drum, bad checksum: 32 results",
        MIDIUtils.analyzeSysEx(
            flags.map((b, i) => (i === flags.length - 2 ? (b + 1) & 0x7f : b))
        ).length === 32
    );
    check(
        "user drum, cut off without F7: the four keys before the last byte",
        MIDIUtils.analyzeSysEx(flags.slice(0, 12)).length === 8
    );
    check(
        "user drum, cut before the data: Other With Data",
        otherWithData(MIDIUtils.analyzeSysEx(flags.slice(0, 7)))
    );
    check(
        "user drum, no F7: 32 results",
        MIDIUtils.analyzeSysEx(flags.slice(0, -1)).length === 32
    );
    check(
        "user drum, two F7 bytes: 32 results",
        MIDIUtils.analyzeSysEx([...flags, 0xf7]).length === 32
    );
}

// 7. Device ID: a GS dump answers to its device ID byte like a data set
{
    const synth = new SpessaSynthProcessor(44_100, { eventsEnabled: false });
    synth.setSystemParameter("deviceID", 0x11);
    synth.systemExclusive(recordPacket());
    check(
        "a device 10 dump on device ID 0x11: ignored",
        synth.midiChannels[0].patch.program === 0
    );
}

// 8. The state tracker takes a group B dump on a track of port B like its 50 messages there
{
    const trackParts = (messages: number[][]) => {
        const midi = new MIDIBuilder({ name: "dump on port B", format: 1 });
        midi.addTrack("A", 0);
        midi.noteOn(0, 1, 0, 60, 100);
        midi.noteOff(480, 1, 0, 60);
        midi.addTrack("B", 1);
        midi.tracks[2].pushEvents(MIDIUtils.reset(0, "gs"));
        for (const syx of messages) midi.systemExclusive(10, 2, syx);
        midi.noteOn(20, 2, 0, 60, 100);
        midi.noteOff(480, 2, 0, 60);
        midi.flush();
        const parsed = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
        const tracker = new MIDIStateTracker(parsed);
        parsed.iterate((e, track) => tracker.process(e, track));
        return tracker.parts;
    };
    const fromDump = trackParts([recordPacket(0x58)]);
    const fromSingles = trackParts(recordSingles(0x50));
    check(
        "tracker: the dump sets the parts like its single messages",
        same(fromDump, fromSingles)
    );
    check(
        "tracker: group B from port B sets part 1 (channel 1) to program 76",
        fromDump[0].patch.program === 76 && fromDump[16].patch.program === 0,
        `${fromDump[0].patch.program} ${fromDump[16]?.patch.program}`
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All checks passed");
