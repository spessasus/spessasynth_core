import type { SysExAcceptedArray } from "../types";

/**
 * How a decoded bulk dump byte is sent as real time messages.
 */
type BulkDumpFieldKind =
    /**
     * The byte is sent as is.
     */
    | "byte"
    /**
     * The bytes from this one on are sent as one message, `count` bytes long.
     */
    | "group"
    /**
     * The byte belongs to the group before it and is not sent by itself.
     */
    | "covered"
    /**
     * The 16 bit master tune, sent as four nibbles.
     */
    | "tune"
    /**
     * The byte is sent as two nibbles, high first.
     */
    | "nibbles"
    /**
     * One message per bit, see `bitAddresses`.
     */
    | "bits"
    /**
     * The part flags byte, which becomes the poly, assign and rhythm messages.
     */
    | "partMode"
    /**
     * The EQ switch of an extension record, FF is on and FE is off.
     */
    | "eqSwitch"
    /**
     * The signed fine tune MSB, its LSB is 12 bytes later (p2B and p37).
     */
    | "fineTune";

/**
 * A decoded bulk dump byte and the real time address it belongs to.
 */
interface BulkDumpField {
    /**
     * How the byte is sent.
     */
    kind: BulkDumpFieldKind;
    /**
     * The real time a2 address. Blocks with `perBlock` set get the block number in the low nibble.
     */
    a2: number;
    /**
     * The real time a3 address.
     */
    a3: number;
    /**
     * Whether the block number goes into the low nibble of a2.
     */
    perBlock: boolean;
    /**
     * The number of bytes in a group, only used by the group kind.
     */
    count?: number;
    /**
     * Whether the message goes after the rest of the packet.
     * Bank and program must come last so the part mode is set first.
     */
    late?: boolean;
    /**
     * The real time a3 address of each bit of a bits field, undefined for bits that are not sent.
     */
    bitAddresses?: (number | undefined)[];
    /**
     * Whether the bits are inverted before they are sent.
     */
    invert?: boolean;
}

/**
 * The size of the SYSTEM/PATCH block (`48`) in decoded bytes.
 */
const SYSTEM_PATCH_SIZE = 0x9_88;

/**
 * The size of the DRUM SETUP block (`49`) in decoded bytes, two maps of 16 planes.
 */
const DRUM_SETUP_SIZE = 0x8_00;

/**
 * Size of one part record in the SYSTEM/PATCH block.
 */
const PART_RECORD_SIZE = 0x70;

/**
 * The start of the PATCH EXTENSION header, after the 16 part records.
 */
const EXTENSION_HEADER_START = 0x7_48;

/**
 * The start of the extension records, after the header.
 */
const EXTENSION_RECORDS_START = 0x7_88;

/**
 * Size of one part extension record.
 */
const EXTENSION_RECORD_SIZE = 0x20;

/**
 * Fills a run of single byte fields.
 * @param table The table to fill.
 * @param start The decoded offset of the first byte.
 * @param a2 The real time a2 address.
 * @param a3 The real time a3 address of the first byte.
 * @param count The number of bytes.
 * @param perBlock Whether the a2 address gets the block number.
 */
function fillRun(
    table: (BulkDumpField | undefined)[],
    start: number,
    a2: number,
    a3: number,
    count: number,
    perBlock: boolean
) {
    for (let i = 0; i < count; i++) {
        table[start + i] = { kind: "byte", a2, a3: a3 + i, perBlock };
    }
}

/**
 * Fills a group, the first byte holds the group and the others are covered by it.
 * @param table The table to fill.
 * @param start The decoded offset of the first byte.
 * @param a2 The real time a2 address.
 * @param a3 The real time a3 address.
 * @param count The number of bytes in the group.
 * @param perBlock Whether the a2 address gets the block number.
 * @param late Whether the group is sent after the rest of the packet.
 */
function fillGroup(
    table: (BulkDumpField | undefined)[],
    start: number,
    a2: number,
    a3: number,
    count: number,
    perBlock: boolean,
    late = false
) {
    table[start] = {
        kind: "group",
        a2,
        a3,
        perBlock,
        count,
        late
    };
    for (let i = 1; i < count; i++) {
        table[start + i] = { kind: "covered", a2, a3, perBlock };
    }
}

/**
 * Decoded bytes 0x00 to 0x47 of the SYSTEM/PATCH block.
 */
const COMMON_FIELDS = new Array<BulkDumpField | undefined>(0x48);
// Master tune, volume, key shift and pan
COMMON_FIELDS[0x00] = { kind: "tune", a2: 0x00, a3: 0x00, perBlock: false };
COMMON_FIELDS[0x01] = { kind: "covered", a2: 0x00, a3: 0x00, perBlock: false };
fillRun(COMMON_FIELDS, 0x02, 0x00, 0x04, 1, false);
fillRun(COMMON_FIELDS, 0x05, 0x00, 0x05, 2, false);
// Patch name. The voice reserve at 0x18 to 0x27 is not sent, only the SC-55 family uses it.
// The SC-88 and SC-88Pro ignore it on receive and the SC-8850 leaves it out of its dump (verified on 88emu)
fillGroup(COMMON_FIELDS, 0x08, 0x01, 0x00, 16, false);
// Reverb, chorus and delay macros and their detail parameters
fillRun(COMMON_FIELDS, 0x2a, 0x01, 0x30, 17, false);
fillRun(COMMON_FIELDS, 0x3b, 0x01, 0x50, 11, false);

/**
 * Decoded bytes of one part record, indexed by the offset inside the record.
 */
const PART_FIELDS = new Array<BulkDumpField | undefined>(PART_RECORD_SIZE);
// Bank and program, then the receive flags (soft, note, PAf, CC, PC, CAf, bend, NRPN in p02,
// RPN, modulation, volume, pan, expression, hold, portamento, sostenuto in p03). A set bit is on
fillGroup(PART_FIELDS, 0x00, 0x10, 0x00, 2, true, true);
fillRun(PART_FIELDS, 0x04, 0x10, 0x02, 1, true);
PART_FIELDS[0x02] = {
    kind: "bits",
    a2: 0x10,
    a3: 0,
    perBlock: true,
    bitAddresses: [0x12, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x0a]
};
PART_FIELDS[0x03] = {
    kind: "bits",
    a2: 0x10,
    a3: 0,
    perBlock: true,
    bitAddresses: [0x09, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11]
};
PART_FIELDS[0x05] = { kind: "partMode", a2: 0x10, a3: 0x13, perBlock: true };
fillRun(PART_FIELDS, 0x06, 0x10, 0x16, 1, true);
PART_FIELDS[0x07] = { kind: "nibbles", a2: 0x10, a3: 0x17, perBlock: true };
fillRun(PART_FIELDS, 0x08, 0x10, 0x19, 1, true);
fillRun(PART_FIELDS, 0x09, 0x10, 0x1c, 1, true);
fillRun(PART_FIELDS, 0x0a, 0x10, 0x1a, 1, true);
fillRun(PART_FIELDS, 0x0b, 0x10, 0x1b, 1, true);
fillRun(PART_FIELDS, 0x0c, 0x10, 0x1d, 1, true);
fillRun(PART_FIELDS, 0x0d, 0x10, 0x1e, 1, true);
fillRun(PART_FIELDS, 0x0e, 0x10, 0x21, 1, true);
fillRun(PART_FIELDS, 0x0f, 0x10, 0x22, 1, true);
fillRun(PART_FIELDS, 0x10, 0x10, 0x30, 8, true);
PART_FIELDS[0x18] = {
    kind: "bits",
    a2: 0x10,
    a3: 0,
    perBlock: true,
    // Bits 0 and 1 are the inverted receive bank select flags.
    // Bits 2 and 7 are the undocumented 40 1x 25 and 26, which the synth does not have
    bitAddresses: [
        0x23,
        0x24,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
    ],
    invert: true
};
fillRun(PART_FIELDS, 0x19, 0x10, 0x2c, 1, true);
// Scale tuning is one message of 12 bytes. Bit 7 of each byte is the undocumented 40 1x 60 to 6B, which is dropped
fillGroup(PART_FIELDS, 0x1a, 0x10, 0x40, 12, true);
fillRun(PART_FIELDS, 0x26, 0x10, 0x1f, 1, true);
fillRun(PART_FIELDS, 0x27, 0x10, 0x20, 1, true);
// Fine tune (40 1x 2A), its second byte is p37
PART_FIELDS[0x2b] = { kind: "fineTune", a2: 0x10, a3: 0x2a, perBlock: true };
PART_FIELDS[0x37] = { kind: "covered", a2: 0x10, a3: 0x2a, perBlock: true };
// Controller matrices, the pad bytes are skipped
fillRun(PART_FIELDS, 0x28, 0x20, 0x00, 3, true);
fillRun(PART_FIELDS, 0x2c, 0x20, 0x03, 8, true);
fillRun(PART_FIELDS, 0x34, 0x20, 0x10, 3, true);
fillRun(PART_FIELDS, 0x38, 0x20, 0x13, 8, true);
fillRun(PART_FIELDS, 0x40, 0x20, 0x20, 3, true);
fillRun(PART_FIELDS, 0x44, 0x20, 0x23, 8, true);
fillRun(PART_FIELDS, 0x4c, 0x20, 0x30, 3, true);
fillRun(PART_FIELDS, 0x50, 0x20, 0x33, 8, true);
fillRun(PART_FIELDS, 0x58, 0x20, 0x40, 3, true);
fillRun(PART_FIELDS, 0x5c, 0x20, 0x43, 8, true);
fillRun(PART_FIELDS, 0x64, 0x20, 0x50, 3, true);
fillRun(PART_FIELDS, 0x68, 0x20, 0x53, 8, true);

/**
 * The PATCH EXTENSION header, 0x40 bytes.
 */
const HEADER_FIELDS = new Array<BulkDumpField | undefined>(0x40);
// EQ, EFX type (16 bit), EFX parameters, EFX sends, EFX control and the send EQ switch
fillRun(HEADER_FIELDS, 0x00, 0x02, 0x00, 4, false);
fillGroup(HEADER_FIELDS, 0x04, 0x03, 0x00, 2, false);
fillRun(HEADER_FIELDS, 0x07, 0x03, 0x03, 20, false);
fillRun(HEADER_FIELDS, 0x1b, 0x03, 0x17, 3, false);
fillRun(HEADER_FIELDS, 0x1f, 0x03, 0x1b, 4, false);
fillRun(HEADER_FIELDS, 0x23, 0x03, 0x1f, 1, false);

/**
 * One part extension record, 0x20 bytes.
 * The undocumented bytes are not sent: a program change in the same dump resets most of them on the units anyway.
 */
const EXTENSION_FIELDS = new Array<BulkDumpField | undefined>(
    EXTENSION_RECORD_SIZE
);
// Tone map number and tone map-0 number.
// The tone map number is a bank LSB (CC 32), used at the part's next program change.
// A file that stores the packets in address order has the extension after the part's bank and program.
// The part then keeps its tone until the next program change, like on the SC-88Pro (verified on 88emu).
// The units send the extension before the part records, so their own dumps select the tone map at once
fillRun(EXTENSION_FIELDS, 0x00, 0x40, 0x00, 2, true);
EXTENSION_FIELDS[0x03] = {
    kind: "eqSwitch",
    a2: 0x40,
    a3: 0x20,
    perBlock: true
};
// Output assign and part EFX assign
fillRun(EXTENSION_FIELDS, 0x0f, 0x40, 0x21, 2, true);

/**
 * Finds the field of a decoded SYSTEM/PATCH offset.
 * @param offset The decoded offset in the block.
 * @param withCommon Whether the common block and the extension header are read (group A only).
 * @returns The field and its part block, or undefined if the byte is not sent.
 */
function findField(offset: number, withCommon: boolean) {
    if (offset < 0x48) {
        const field = withCommon ? COMMON_FIELDS[offset] : undefined;
        return field && { field, block: 0 };
    }
    if (offset < EXTENSION_HEADER_START) {
        const relative = offset - 0x48;
        const field = PART_FIELDS[relative % PART_RECORD_SIZE];
        return (
            field && {
                field,
                block: Math.floor(relative / PART_RECORD_SIZE)
            }
        );
    }
    if (offset < EXTENSION_RECORDS_START) {
        const field = withCommon
            ? HEADER_FIELDS[offset - EXTENSION_HEADER_START]
            : undefined;
        return field && { field, block: 0 };
    }
    const relative = offset - EXTENSION_RECORDS_START;
    const field = EXTENSION_FIELDS[relative % EXTENSION_RECORD_SIZE];
    return (
        field && {
            field,
            block: Math.floor(relative / EXTENSION_RECORD_SIZE)
        }
    );
}

/**
 * Finds the checksum of a Roland GS bulk dump packet (`41 dev 42 12 a1 a2 a3 data... sum F7`) and checks it.
 * The checksum is the byte before F7, the last byte of a message without F7, or the byte before F0 when a file runs
 * into the next message. A cut off packet fails the checksum.
 * @param syx The packet, without F0.
 * @returns The index of the checksum, which is also the end of the data, or undefined if a byte above 7F other than
 * F7 or F0 ends the data or the checksum is wrong.
 * @internal
 */
export function gsPacketChecksum(syx: SysExAcceptedArray) {
    let end = 7;
    while (end < syx.length && syx[end] <= 0x7f) end++;
    if (
        end < 8 ||
        (end !== syx.length && syx[end] !== 0xf7 && syx[end] !== 0xf0)
    )
        return undefined;
    // The checksum makes the low seven bits of the address, data and itself zero
    let sum = 0;
    for (let i = 4; i < end; i++) sum += syx[i];
    return (sum & 0x7f) === 0 ? end - 1 : undefined;
}

/**
 * Splits a Roland GS bulk dump packet into the real time GS messages it stands for.
 *
 * The supported blocks are SYSTEM/PATCH (`48`, with the PATCH EXTENSION) and DRUM SETUP (`49`) of group A,
 * and the SYSTEM/PATCH block of group B (`58`), which becomes the block B messages (`50`).
 * Group B leaves out the common block, the extension header and the DRUM SETUP: the synth has one set of system
 * parameters, effects and drum maps, and the group B copies would overwrite those of group A.
 * Each packet is decoded on its own, so packets can arrive over several ticks.
 * The bank and program messages come after the other messages of the packet,
 * so the part mode is set before the kit or tone is selected.
 * Layout and values were verified on 88emu (SC-55, SC-55mkII, SC-88, SC-88Pro and SC-8850).
 * @param syx The packet, without F0.
 * @returns The real time messages (`41 dev 42 12 a1 a2 a3 data... sum F7`, without F0, `dev` is the packet's
 * device ID), or undefined if the packet is not a supported bulk dump or is malformed (see {@link gsPacketChecksum}),
 * a nibble is above 0F, the data stops in the middle of a byte or the packet cuts a field of more than one byte.
 * @internal
 */
export function splitGSBulkDump(syx: SysExAcceptedArray) {
    if (syx[0] !== 0x41 || syx[2] !== 0x42 || syx[3] !== 0x12) return undefined;
    const block = syx[4];
    const group = block >> 4;
    const isDrumSetup = (block & 0x0f) === 0x09;
    if (
        (group !== 0x4 && group !== 0x5) ||
        (!isDrumSetup && (block & 0x0f) !== 0x08)
    )
        return undefined;
    // Group B DRUM SETUP (59) is left out, as the synth's drum maps have no port.
    // Its 51 messages would edit the maps of every port, and a full dump sends both groups' maps after each other.
    // The group B defaults would then overwrite group A's edits
    if (group === 0x5 && isDrumSetup) return undefined;
    const a1 = group === 0x4 ? 0x40 : 0x50;
    const dataEnd = gsPacketChecksum(syx);
    if (dataEnd === undefined) return undefined;
    const dataLength = dataEnd - 7;

    const device = syx[1];
    const messages = new Array<number[]>();
    const message = (
        address: number,
        a2: number,
        a3: number,
        data: number[]
    ) => {
        let total = address + a2 + a3;
        for (const value of data) total += value;
        return [
            0x41,
            device,
            0x42,
            0x12,
            address,
            a2,
            a3,
            ...data,
            (0x80 - (total & 0x7f)) & 0x7f,
            0xf7
        ];
    };

    // The delay send planes (49 0F and 49 1F) are not nibblized, one raw byte per key from key a3
    if (isDrumSetup && (syx[5] & 0x0f) === 0x0f) {
        const map = syx[5] >> 4;
        if (map > 1) return undefined;
        for (let i = 0; i < dataLength && syx[6] + i < 128; i++)
            messages.push(
                message(a1 + 1, (map << 4) | 9, syx[6] + i, [syx[7 + i]])
            );
        return messages;
    }

    // Everything else is nibblized, high nibble first, and the address is a nibble offset
    if (dataLength % 2 !== 0) return undefined;
    for (let i = 7; i < dataEnd; i++) if (syx[i] > 0x0f) return undefined;
    let nibbleOffset = (syx[5] << 7) | syx[6];
    // The SC-8850 sends the first extension packet of group B as 58 1D 00 with 128 nibbles (verified on 88emu).
    // A real 1D 00 packet has 16 nibbles, so this one belongs at 1D 10
    if (
        group === 0x5 &&
        !isDrumSetup &&
        syx[5] === 0x1d &&
        syx[6] === 0 &&
        dataLength === 128
    )
        nibbleOffset += 0x10;
    if (nibbleOffset % 2 !== 0) return undefined;
    const start = nibbleOffset >> 1;
    const count = dataLength >> 1;
    const byte = (index: number) =>
        (syx[7 + index * 2] << 4) | syx[8 + index * 2];

    if (isDrumSetup) {
        for (let i = 0; i < count; i++) {
            const offset = start + i;
            if (offset >= DRUM_SETUP_SIZE) break;
            // Each map is 16 planes of 64 keys. The planes come in pairs, the second one holds keys 64 to 127
            const map = offset >> 10;
            const plane = (offset >> 6) & 0xf;
            const key = offset & 0x3f;
            const midiNote = key + (plane & 1) * 64;
            const value = byte(i);
            if (plane < 0xc) {
                // Play key, level, assign group, pan, reverb and chorus
                messages.push(
                    message(a1 + 1, (map << 4) | ((plane >> 1) + 1), midiNote, [
                        value
                    ])
                );
            } else if (plane < 0xe) {
                // Receive note flags, bit 0 is note off and bit 4 is note on.
                // The units also set bit 3 after chorus or delay edits (verified on 88emu), so only the two bits count
                messages.push(
                    message(a1 + 1, (map << 4) | 7, midiNote, [value & 1]),
                    message(a1 + 1, (map << 4) | 8, midiNote, [
                        (value >> 4) & 1
                    ])
                );
            } else if (plane === 0xe && key < 12) {
                // The map name is 12 characters at the start of plane E, a packet that cuts it is malformed
                if (i < key || i - key + 12 > count) return undefined;
                if (key > 0) continue;
                const name = new Array<number>();
                for (let c = 0; c < 12; c++) name.push(byte(i + c) & 0x7f);
                messages.push(message(a1 + 1, map << 4, 0, name));
            }
        }
        return messages;
    }

    const withCommon = group === 0x4;
    // The bank and program messages go after the rest of the packet
    const late = new Array<number[]>();
    // A field of more than one byte must be whole in the packet, so a packet that cuts one is malformed.
    // The other bytes of a field are marked when its first byte is read, a byte that isn't marked is cut from its field
    const covered = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        const offset = start + i;
        if (offset >= SYSTEM_PATCH_SIZE) break;
        const found = findField(offset, withCommon);
        if (!found) continue;
        const { field, block } = found;
        const a2 = field.perBlock ? field.a2 | block : field.a2;
        const value = byte(i);
        switch (field.kind) {
            case "covered": {
                if (covered[i] === 0) return undefined;
                break;
            }

            case "byte": {
                messages.push(message(a1, a2, field.a3, [value]));
                break;
            }

            case "group": {
                const size = field.count ?? 1;
                if (i + size > count) return undefined;
                const data = new Array<number>();
                for (let b = 0; b < size; b++) {
                    covered[i + b] = 1;
                    data.push(byte(i + b) & 0x7f);
                }
                (field.late ? late : messages).push(
                    message(a1, a2, field.a3, data)
                );
                break;
            }

            case "tune": {
                if (i + 1 >= count) return undefined;
                covered[i + 1] = 1;
                const tune = (value << 8) | byte(i + 1);
                messages.push(
                    message(a1, a2, field.a3, [
                        (tune >> 12) & 0xf,
                        (tune >> 8) & 0xf,
                        (tune >> 4) & 0xf,
                        tune & 0xf
                    ])
                );
                break;
            }

            case "fineTune": {
                // The MSB is stored signed (minus 0x40), the LSB is p37
                if (i + 0x0c >= count) return undefined;
                covered[i + 0x0c] = 1;
                messages.push(
                    message(a1, a2, field.a3, [
                        (value + 0x40) & 0x7f,
                        byte(i + 0x0c) & 0x7f
                    ])
                );
                break;
            }

            case "nibbles": {
                messages.push(
                    message(a1, a2, field.a3, [value >> 4, value & 0xf])
                );
                break;
            }

            case "bits": {
                const addresses = field.bitAddresses ?? [];
                for (const [bit, a3] of addresses.entries()) {
                    if (a3 === undefined) continue;
                    let bitValue = (value >> bit) & 1;
                    if (field.invert) bitValue ^= 1;
                    messages.push(message(a1, a2, a3, [bitValue]));
                }
                break;
            }

            case "partMode": {
                // Bit 7 is poly, bits 1 and 0 are the assign mode.
                // Bit 4 means use for rhythm, bit 5 is map 1 and bit 6 is map 2
                let rhythm = 0;
                if (value & 0x10) {
                    if (value & 0x20) rhythm = 1;
                    else if (value & 0x40) rhythm = 2;
                }
                messages.push(
                    message(a1, a2, 0x13, [(value >> 7) & 1]),
                    message(a1, a2, 0x14, [value & 3]),
                    message(a1, a2, 0x15, [rhythm])
                );
                break;
            }

            case "eqSwitch": {
                messages.push(
                    message(a1, a2, field.a3, [value === 0xff ? 1 : 0])
                );
                break;
            }
        }
    }
    messages.push(...late);
    return messages;
}
