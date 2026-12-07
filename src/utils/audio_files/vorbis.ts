import { StbVorbis } from "stb-vorbis";
import { readLittleEndian } from "../byte_functions/little_endian";
import { readBinaryString } from "../byte_functions/string";
import { zeroNonFinite } from "./pcm";

/**
 * Vorbis.ts
 * purpose: reads Ogg Vorbis streams. It's the only file that uses stb-vorbis
 */

// The identification header: packet type 1, "vorbis", version, channels, rate, bitrates, block sizes and framing
const IDENTIFICATION_HEADER_SIZE = 30;

/**
 * Reads the identification header that starts the first page of an Ogg Vorbis stream.
 * @returns The channels and the sample rate, or undefined if the data isn't an Ogg Vorbis stream.
 */
export function readVorbisHeader(file: Uint8Array) {
    // The header comes after the segment table of the first page
    const header = 27 + file[26];
    if (
        readBinaryString(file, 4) !== "OggS" ||
        file[header] !== 1 ||
        readBinaryString(file, 6, header + 1) !== "vorbis" ||
        header + IDENTIFICATION_HEADER_SIZE > file.length
    )
        return undefined;
    return {
        channels: file[header + 11],
        sampleRate: readLittleEndian(file, 4, header + 12)
    };
}

/**
 * Gets the length of an Ogg Vorbis stream in sample points, without decoding it.
 * The positions of its pages are only timestamps, since a stream can start late or have gaps.
 * So the points are counted from the sizes of the packets.
 */
export function getVorbisLength(file: Uint8Array) {
    let length = 0;
    let points = 0;
    let lastPosition = 0;
    let lastBlock = 0;
    let packet = 0;
    let page = 0;
    // The two block sizes are in the identification header, which starts the first page
    const blockSizes = file[27 + file[26] + 28];
    while (readBinaryString(file, 4, page) === "OggS") {
        const position = readLittleEndian(file, 4, page + 6);
        const segments = file.subarray(page + 27, page + 27 + file[page + 26]);
        page += 27 + segments.length;
        let pagePoints = 0;
        for (const size of segments) {
            packet ||= page;
            page += size;
            // A packet ends with a segment that isn't full
            if (size === 255) continue;
            // Header packets are odd. In the others, the second bit selects one of the two block sizes.
            // That's how libvorbis writes them, which every SF3 tool uses. With other modes the length is wrong,
            // But never longer than the last position
            if (file[packet] % 2 === 0) {
                const isLong = (file[packet] & 2) > 0;
                const block = 1 << (isLong ? blockSizes >> 4 : blockSizes & 15);
                // The first block only starts the overlap
                if (lastBlock > 0) pagePoints += (lastBlock + block) / 4;
                lastBlock = block;
            }
            packet = 0;
        }
        if (pagePoints === 0) continue;
        // The last page can end before its packets do.
        // A damaged position becomes a large number here and cuts nothing
        length = points + Math.min(pagePoints, (position - lastPosition) >>> 0);
        points += pagePoints;
        lastPosition = position;
    }
    return Math.min(length, lastPosition);
}

/**
 * Decodes a whole Ogg Vorbis stream.
 * @returns One array per channel, or undefined if it can't be decoded. That includes a stream with only its headers,
 * which has no audio to lose but can't be decoded either, and every stream before stb-vorbis is ready.
 */
export function decodeVorbis(file: Uint8Array) {
    let channels: Float32Array[];
    try {
        ({ channels } = StbVorbis.decode(file));
    } catch {
        // The error of stb-vorbis doesn't help, so the caller only says that the data can't be decoded
        return undefined;
    }
    for (const channel of channels) zeroNonFinite(channel);
    return channels;
}

/**
 * Resolves when Ogg Vorbis streams can be decoded.
 * @internal
 */
export const VORBIS_READY: Promise<void> = StbVorbis.ready;
