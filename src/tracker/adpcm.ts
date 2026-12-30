import type { IndexedByteArray } from "../utils/indexed_array";

/**
 * The size of the delta table at the start of ADPCM sample data.
 */
export const ADPCM_TABLE_SIZE = 16;

/**
 * Decodes ModPlug 4-bit ADPCM sample data: a 16 entry delta table followed by two table indexes per byte.
 * @param binary The file data.
 * @param offset The offset of the sample data.
 * @param length The number of sample points.
 * @returns The decoded sample data, shorter if the file ends before.
 */
export function decodeADPCM(
    binary: IndexedByteArray,
    offset: number,
    length: number
) {
    const available = (binary.length - offset - ADPCM_TABLE_SIZE) * 2;
    const data = new Float32Array(Math.max(0, Math.min(length, available)));
    let value = 0;
    for (let n = 0; n < data.length; n++) {
        const byte = binary[offset + ADPCM_TABLE_SIZE + (n >> 1)];
        // The low nibble comes first
        const index = n & 1 ? byte >> 4 : byte & 0x0f;
        value = (value + binary[offset + index]) & 0xff;
        data[n] = ((value << 24) >> 24) / 128;
    }
    return data;
}
