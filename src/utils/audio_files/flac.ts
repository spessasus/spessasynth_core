import { readBigEndian } from "../byte_functions/big_endian";

/**
 * Flac.ts
 * purpose: reads native FLAC streams (RFC 9639). FLAC in an Ogg stream is not one
 */

// "fLaC", the header of the first metadata block and the streaminfo in it
const STREAMINFO_END = 42;

// Most samples are shorter than this. Longer ones only take more memory once that many points were decoded
const MAX_TRUSTED_LENGTH = 1 << 20;

// Real audio has about one point for each byte. With more than this the header may be damaged, or it's mostly silence
const MAX_POINTS_PER_BYTE = 16;

// A fixed predictor is a linear predictor with one of these, and without a shift
const FIXED_COEFFICIENTS = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];

/**
 * Reads the streaminfo block of a native FLAC stream.
 * @returns The format and the length in sample points, which is 0 if the stream doesn't say it.
 * Undefined if the data isn't a native FLAC stream.
 */
export function readFLACHeader(file: Uint8Array) {
    if (
        file.length < STREAMINFO_END ||
        readBigEndian(file, 4) !== 0x66_4c_61_43 ||
        // Streaminfo has the type 0 and always comes first. The highest bit marks the last block
        (file[4] & 0x7f) !== 0
    )
        return undefined;
    // 20 bits for the rate, 3 for the channels, 5 for the bit depth and 36 for the length
    const format = readBigEndian(file, 4, 18);
    return {
        channels: ((format >> 9) & 7) + 1,
        sampleRate: format >>> 12,
        bits: ((format >> 4) & 31) + 1,
        length: (format & 15) * 2 ** 32 + readBigEndian(file, 4, 22)
    };
}

/**
 * Gets the length of a native FLAC stream in sample points.
 * It's decoded only if the header doesn't have a likely length, since the frames don't say where the next one starts.
 */
export function getFLACLength(file: Uint8Array) {
    const length = readFLACHeader(file)?.length ?? 0;
    return length > 0 && length <= file.length * MAX_POINTS_PER_BYTE
        ? length
        : (decodeFLAC(file)?.[0].length ?? 0);
}

/**
 * Gets the 32 bits at a bit position. The position has 32 bits too, so the audio of a stream ends after 512 MB.
 * @throws RangeError past the end, which is what stops the decoding of a stream that was cut.
 */
function peek(view: DataView, pos: number) {
    const byte = pos >>> 3;
    const bit = pos & 7;
    return (
        (view.getInt32(byte) << bit) | (view.getUint8(byte + 4) >>> (8 - bit))
    );
}

/**
 * Reads Rice codes: a number of 0 bits, a 1 bit, and the lowest bits of the value.
 * About half of the decoding time goes here and the other half to {@link predict}.
 * @returns The bit position after them.
 */
function readRiceCodes(
    view: DataView,
    pos: number,
    lowBits: number,
    out: Int32Array,
    start: number,
    end: number
) {
    const maxZeros = 31 - lowBits;
    // The 1 bit stays in front of the lowest bits and adds one to this, so it starts one lower
    let high = -1;
    for (let i = start; i < end;) {
        const word = peek(view, pos);
        const zeros = Math.clz32(word);
        high += zeros;
        pos += zeros;
        // The code doesn't fit in the 32 bits, so we look again from its 1 bit, or from where more zeros may follow
        if (zeros > maxZeros) continue;
        const value = (word >>> (maxZeros - zeros)) + (high << lowBits);
        // The lowest bit is the sign
        out[i++] = (value >>> 1) ^ -(value & 1);
        pos += lowBits + 1;
        high = -1;
    }
    return pos;
}

/**
 * Adds the prediction from the points before it to each point.
 */
function predict(
    out: Int32Array,
    start: number,
    end: number,
    coefficients: number[],
    shift: number,
    bits: number
) {
    const order = coefficients.length;
    let gain = 0;
    for (const c of coefficients) gain += Math.abs(c);
    // Integers are twice as fast, but the sum has to fit in 32 bits
    if (gain * 2 ** bits < 2 ** 32)
        for (let i = start; i < end; i++) {
            let sum = 0;
            for (let j = 0; j < order; j++)
                sum = (sum + Math.imul(coefficients[j], out[i - 1 - j])) | 0;
            out[i] += sum >> shift;
        }
    else {
        const scale = 2 ** -shift;
        for (let i = start; i < end; i++) {
            let sum = 0;
            for (let j = 0; j < order; j++)
                sum += coefficients[j] * out[i - 1 - j];
            out[i] += Math.floor(sum * scale);
        }
    }
}

/**
 * Reads a subframe, the points of one channel in a frame.
 * It only checks for invalid values that could make it run forever.
 * The others give wrong points, and the checksum of a damaged frame fails later.
 * @returns The bit position after it.
 */
function readSubframe(
    view: DataView,
    pos: number,
    bits: number,
    out: Int32Array,
    start: number,
    size: number
) {
    const signed = (n: number) => {
        // A shift by 32 does nothing, so 0 bits can't be read like the others
        const value = n && peek(view, pos) >> (32 - n);
        pos += n;
        return value;
    };
    const unsigned = (n: number) => signed(n) & ((1 << n) - 1);

    const end = start + size;
    const header = unsigned(8);
    const type = header >> 1;
    let wastedBits = 0;
    if (header & 1) {
        wastedBits = Math.clz32(peek(view, pos)) + 1;
        pos += wastedBits;
        // Reading a negative number of bits would go back, and the same frame could repeat forever
        bits = Math.max(bits - wastedBits, 0);
    }

    if (type === 0) out.fill(signed(bits), start, end);
    else {
        // Type 1 stores every point, 8 to 12 are the fixed predictors, and 32 to 63 have their own coefficients
        const isLinear = type > 31;
        const order = type === 1 ? size : type - (isLinear ? 31 : 8);
        let i = start;
        while (i < start + order) out[i++] = signed(bits);
        if (i < end) {
            const first = i;
            let coefficients = FIXED_COEFFICIENTS[order];
            let shift = 0;
            if (isLinear) {
                const precision = unsigned(4) + 1;
                shift = signed(5);
                coefficients = Array.from({ length: order }, () =>
                    signed(precision)
                );
            }
            // With any other number here than 0 and 1, readRiceCodes could get more than 30 bits and never end
            const parameterBits = unsigned(2) === 0 ? 4 : 5;
            const partitionSize = size >> unsigned(4);
            // The first partition is shorter, since it starts after the points that are stored
            for (
                let stop = start + partitionSize;
                i < end;
                stop += partitionSize
            ) {
                const lowBits = unsigned(parameterBits);
                // The highest number means that the points aren't Rice codes
                if (lowBits === (1 << parameterBits) - 1) {
                    const n = unsigned(5);
                    while (i < stop) out[i++] = signed(n);
                } else {
                    pos = readRiceCodes(view, pos, lowBits, out, i, stop);
                    i = stop;
                }
            }
            predict(out, first, end, coefficients, shift, bits);
        }
    }
    if (wastedBits) for (let i = start; i < end; i++) out[i] <<= wastedBits;
    return pos;
}

/**
 * Checks the CRC-16 that ends a frame. With it, the whole frame is a multiple of x^16 + x^15 + x^2 + 1.
 * That is (x + 1) * (x^15 + x + 1), and checking the two on their own needs no table.
 */
function isFrameIntact(bytes: Uint8Array, start: number, end: number) {
    // A multiple of x + 1 has an even number of 1 bits
    let parity = 0;
    let remainder = 0;
    for (let i = start; i < end; i++) {
        parity ^= bytes[i];
        remainder = (remainder << 8) | bytes[i];
        // X^15 is the same as x + 1 here, so the bits from 15 on move down to 1 and 0
        const high = remainder >> 15;
        remainder = (remainder & 0x7f_ff) ^ high ^ (high << 1);
    }
    for (let n = 4; n > 0; n >>= 1) parity ^= parity >> n;
    return remainder === 0 && (parity & 1) === 0;
}

/**
 * Decodes a whole native FLAC stream with one channel. Core plays no others.
 * The audio ends before the first damaged frame, which would be loud noise.
 * @returns One array per channel, like the other decoders, or undefined if nothing can be decoded.
 * It can be longer than the length in the header, if that one is wrong.
 */
export function decodeFLAC(file: Uint8Array) {
    const header = readFLACHeader(file);
    if (header?.channels !== 1) return undefined;
    // Peek reads up to 5 bytes. With some zeros at the end, only a stream that was cut gets past it
    const bytes = new Uint8Array(file.length + 8);
    bytes.set(file);
    const view = new DataView(bytes.buffer);

    let frame = 4;
    for (let isLast = false; !isLast;) {
        // A damaged size can lead past the end, where no frame is found
        isLast = !(bytes[frame] < 0x80);
        frame += 4 + readBigEndian(bytes, 3, frame + 1);
    }

    let points = new Int32Array(Math.min(header.length, MAX_TRUSTED_LENGTH));
    let length = 0;
    try {
        for (;;) {
            // 15 bits that start every frame, the block size, the sample rate, the channels and the bit depth
            const start = view.getInt32(frame);
            if (start >>> 17 !== 0x7f_fc) break;
            const sizeCode = (start >> 12) & 15;
            const rateCode = (start >> 8) & 15;
            // The number of the frame is coded like UTF-8, so the 1 bits it starts with are its size
            let pos =
                frame + 4 + Math.max(Math.clz32(~view.getInt32(frame + 4)), 1);
            let size =
                sizeCode < 2 ? 192 : (sizeCode < 6 ? 144 : 1) << sizeCode;
            if (sizeCode === 6 || sizeCode === 7) {
                const sizeBytes = sizeCode - 5;
                size = readBigEndian(bytes, sizeBytes, pos) + 1;
                pos += sizeBytes;
            }
            if (rateCode > 11) pos += rateCode === 12 ? 1 : 2;

            const end = length + size;
            if (end > points.length) {
                const longer = new Int32Array(end * 2);
                longer.set(points);
                points = longer;
            }
            // The checksum of the header is skipped, since the one of the frame covers it too
            pos = readSubframe(
                view,
                (pos + 1) * 8,
                header.bits,
                points,
                length,
                size
            );
            const next = Math.ceil(pos / 8) + 2;
            if (!isFrameIntact(bytes, frame, next)) break;
            frame = next;
            length = end;
        }
    } catch {
        // The stream was cut, or it has a predictor that doesn't exist. What was decoded before is kept
    }
    if (length === 0) return undefined;

    // Both arrays use the same memory. Each point is read before its float takes its place
    const audio = new Float32Array(
        points.buffer,
        points.byteOffset,
        points.length
    );
    const scale = 2 ** (1 - header.bits);
    for (let i = 0; i < length; i++) audio[i] = points[i] * scale;
    return [length === audio.length ? audio : audio.slice(0, length)];
}
