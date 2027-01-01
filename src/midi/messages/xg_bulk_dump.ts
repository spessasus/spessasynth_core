import type { SysExAcceptedArray } from "../../utils/types";
import { sysExDataEnd } from "./sysex_data";

/**
 * One block of the XG parameter change tables, the unit of an XG bulk dump.
 */
interface XGBulkBlock {
    /**
     * Which address bytes the block fixes:
     * - `fixed`: all three.
     * - `numbered`: the first and the third, the second is a part, an insertion effect or a display position.
     * - `drum`: the high nibble of the first byte (the low one is the drum setup number) and the third,
     *   the second is the key.
     */
    kind: "fixed" | "numbered" | "drum";
    /**
     * The start address. The bytes the kind leaves open are 0.
     */
    address: readonly [number, number, number];
    /**
     * The TOTAL SIZE of the block, the byte count of a dump of the whole block.
     */
    size: number;
    /**
     * The parameters that take more than one data byte, by their third address byte, with their byte count.
     */
    wide?: Readonly<Record<number, number>>;
    /**
     * The bytes the spec marks as not used, by their third address byte. They give no message.
     */
    unused?: readonly number[];
    /**
     * The one-byte forms of the effect parameters 1-10, by their third address byte. A dump of the whole block holds them,
     * but the bulk reception ignores them when the dump's effect type uses the MSB and LSB forms
     * (see {@link XG_MSB_PARAMETER_TYPES}), so they give no message then.
     */
    shortForms?: readonly number[];
}

/**
 * The effect type MSBs whose parameters 1-10 take the MSB and LSB form: DELAY L,C,R, DELAY L,R, ECHO and CROSS DELAY
 * (Yamaha XG spec v1.32, the note under table 3-5).
 */
const XG_MSB_PARAMETER_TYPES = new Set([0x05, 0x06, 0x07, 0x08]);

/**
 * Parameters of two data bytes each (MSB and LSB), starting at an address.
 * @param first The address of the first one.
 * @param count How many there are.
 */
function pairs(first: number, count: number) {
    const wide: Record<number, number> = {};
    for (let i = 0; i < count; i++) wide[first + i * 2] = 2;
    return wide;
}

/**
 * Addresses from first to last, both included.
 * @param first The first address.
 * @param last The last address.
 */
function span(first: number, last: number) {
    const addresses = new Array<number>();
    for (let a = first; a <= last; a++) addresses.push(a);
    return addresses;
}

/**
 * The blocks of the XG parameter change tables with a TOTAL SIZE (Yamaha XG spec v1.32, tables 3-1 to 3-9).
 * The system information (01 00 00) is left out, it is only sent and never received.
 * The A/D system (11 00 00) has a garbled TOTAL SIZE in the XG spec (an `11 00 nn` A/D SETUP of size 64 under table
 * 3-8-1), its size comes from the MU128 and MU2000 data lists.
 * The variation block has no one-byte form of its parameters 1-10, so only the insertion block has short forms.
 */
export const XG_BULK_BLOCKS: readonly XGBulkBlock[] = [
    // SYSTEM, the master tune takes four nibbles
    {
        kind: "fixed",
        address: [0x00, 0x00, 0x00],
        size: 0x07,
        wide: { 0x00: 4 }
    },
    // EFFECT 1: reverb, chorus and variation, each type takes MSB and LSB
    {
        kind: "fixed",
        address: [0x02, 0x01, 0x00],
        size: 0x0e,
        wide: { 0x00: 2 }
    },
    { kind: "fixed", address: [0x02, 0x01, 0x10], size: 0x06 },
    {
        kind: "fixed",
        address: [0x02, 0x01, 0x20],
        size: 0x0f,
        wide: { 0x20: 2 }
    },
    { kind: "fixed", address: [0x02, 0x01, 0x30], size: 0x06 },
    // The variation parameters 1-10 take MSB and LSB
    {
        kind: "fixed",
        address: [0x02, 0x01, 0x40],
        size: 0x21,
        wide: pairs(0x40, 11)
    },
    { kind: "fixed", address: [0x02, 0x01, 0x70], size: 0x06 },
    // MULTI EQ
    {
        kind: "fixed",
        address: [0x02, 0x40, 0x00],
        size: 0x15,
        unused: [0x08, 0x0c, 0x10]
    },
    // EFFECT 2, insertion n
    {
        kind: "numbered",
        address: [0x03, 0x00, 0x00],
        size: 0x12,
        wide: { 0x00: 2 },
        shortForms: span(0x02, 0x0b)
    },
    { kind: "numbered", address: [0x03, 0x00, 0x20], size: 0x06 },
    {
        kind: "numbered",
        address: [0x03, 0x00, 0x30],
        size: 0x14,
        wide: pairs(0x30, 10)
    },
    // DISPLAY DATA, the letters and the bitmap are one message each
    {
        kind: "fixed",
        address: [0x06, 0x00, 0x00],
        size: 0x20,
        wide: { 0x00: 0x20 }
    },
    {
        kind: "numbered",
        address: [0x07, 0x00, 0x00],
        size: 0x30,
        wide: { 0x00: 0x30 }
    },
    // MULTI PART, the detune takes two nibbles
    {
        kind: "numbered",
        address: [0x08, 0x00, 0x00],
        size: 0x29,
        wide: { 0x09: 2 }
    },
    { kind: "numbered", address: [0x08, 0x00, 0x30], size: 0x3f },
    { kind: "numbered", address: [0x08, 0x00, 0x70], size: 0x04 },
    { kind: "numbered", address: [0x08, 0x00, 0x74], size: 0x0c },
    // MULTI PART for VL
    {
        kind: "numbered",
        address: [0x09, 0x00, 0x00],
        size: 0x17,
        unused: [0x01]
    },
    // MULTI PART additional: output select, high pass filter, high pass filter control depths
    { kind: "numbered", address: [0x0a, 0x00, 0x10], size: 0x01 },
    { kind: "numbered", address: [0x0a, 0x00, 0x20], size: 0x02 },
    { kind: "numbered", address: [0x0a, 0x00, 0x22], size: 0x06 },
    // A/D PART
    {
        kind: "numbered",
        address: [0x10, 0x00, 0x00],
        size: 0x15,
        unused: [...span(0x05, 0x0a), 0x0c, 0x0d, 0x0f, 0x10]
    },
    {
        kind: "numbered",
        address: [0x10, 0x00, 0x30],
        size: 0x31,
        unused: [
            0x30,
            0x31,
            ...span(0x34, 0x38),
            ...span(0x3c, 0x3f),
            ...span(0x41, 0x58),
            ...span(0x5a, 0x5f)
        ]
    },
    // A/D SYSTEM
    { kind: "fixed", address: [0x11, 0x00, 0x00], size: 0x01 },
    // DRUM SETUP n, the source drum kit takes four bytes (bank MSB, bank LSB, program and key)
    { kind: "drum", address: [0x30, 0x00, 0x00], size: 0x10 },
    // The XG spec gives a TOTAL SIZE of 0F but names only 20-2D.
    // The MU128 and MU2000 data lists give 0E, which is also what files send
    { kind: "drum", address: [0x30, 0x00, 0x20], size: 0x0e },
    { kind: "drum", address: [0x30, 0x00, 0x40], size: 0x01 },
    { kind: "drum", address: [0x30, 0x00, 0x50], size: 0x02 },
    { kind: "drum", address: [0x30, 0x00, 0x60], size: 0x02 },
    { kind: "drum", address: [0x30, 0x00, 0x70], size: 0x04, wide: { 0x70: 4 } }
];

/**
 * Splits an XG bulk dump (`43 0n 4C bh bl ah am al data... sum`) into the parameter change messages it stands for,
 * the way S-YXG50 receives it (verified on S-YXG50).
 * The byte count and the checksum are never checked. The data runs from the start address up to the byte before the
 * end of the message (F7, any other status byte or the end of the array), that last byte is the checksum.
 * The start may be any parameter of a block. The data fills the parameters from there in address order and stops at the
 * end of the block, the bytes after it are ignored. A parameter of more than one byte that the data cuts off is left
 * out. Parameters of more than one byte stay whole, the unused bytes give no message.
 * The part mode comes first, S-YXG50 keeps the bank and program of the same dump (verified on S-YXG50).
 * @param syx The dump, without F0.
 * @returns The parameter change messages (`43 1n 4C a1 a2 a3 data... F7`, without F0, `n` is the dump's device
 * number), or undefined if the dump can't be received (the start address isn't a parameter of a block) or gives no
 * message.
 */
export function splitXGBulkDump(syx: SysExAcceptedArray) {
    if (syx[0] !== 0x43 || (syx[1] & 0xf0) !== 0x00 || syx[2] !== 0x4c)
        return undefined;
    // The message ends at the first status byte (normally F7) or at the end of the array
    const end = sysExDataEnd(syx, 3);
    // The byte count and the three address bytes come before the data
    if (end < 8) return undefined;
    const a1 = syx[5];
    const a2 = syx[6];
    const a3 = syx[7];
    const block = XG_BULK_BLOCKS.find((b) => {
        const [b1, b2, b3] = b.address;
        if (a3 < b3 || a3 >= b3 + b.size) return false;
        switch (b.kind) {
            case "fixed": {
                return b1 === a1 && b2 === a2;
            }

            case "numbered": {
                return b1 === a1;
            }

            case "drum": {
                return a1 >> 4 === b1 >> 4;
            }
        }
    });
    if (!block) return undefined;
    const blockStart = block.address[2];
    const blockEnd = blockStart + block.size;
    // The start must be a parameter, not the second byte of one
    let address = blockStart;
    while (address < a3) address += block.wide?.[address] ?? 1;
    if (address !== a3) return undefined;

    // The last byte before the end is the checksum, it is never data
    const dataEnd = end - 1;
    // The type MSB is the first data byte of a block that has short forms.
    // A dump that starts after it doesn't hold the type, so its short forms are read like parameter changes
    const skipped =
        block.shortForms !== undefined &&
        a3 === blockStart &&
        dataEnd > 8 &&
        XG_MSB_PARAMETER_TYPES.has(syx[8])
            ? block.shortForms
            : undefined;
    const device = 0x10 | (syx[1] & 0x0f);
    const messages = new Array<number[]>();
    for (let i = 8; address < blockEnd;) {
        const size = block.wide?.[address] ?? 1;
        // S-YXG50 drops a value the end of the data cuts off and keeps the ones before it
        if (i + size > dataEnd) break;
        if (!block.unused?.includes(address) && !skipped?.includes(address)) {
            const message = [0x43, device, 0x4c, a1, a2, address];
            for (let j = i; j < i + size; j++) message.push(syx[j]);
            message.push(0xf7);
            // The part mode sets the part's bank and program again, so it goes before the ones of the dump
            if (a1 === 0x08 && address === 0x07) messages.unshift(message);
            else messages.push(message);
        }
        address += size;
        i += size;
    }
    return messages.length > 0 ? messages : undefined;
}
