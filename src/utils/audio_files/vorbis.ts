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
 * Splits a chained stream into its links, the streams that follow one another, each starting with its headers.
 * A sample has one channel count and one rate, so the chain ends before a link with others.
 */
function splitLinks(file: Uint8Array) {
    const first = readVorbisHeader(file);
    const links = new Array<Uint8Array>();
    let start = 0;
    let page = 0;
    while (readBinaryString(file, 4, page) === "OggS") {
        // The header type has bit 2 set on the first page of a link
        if ((file[page + 5] & 2) !== 0 && page > start) {
            links.push(file.subarray(start, page));
            start = page;
            const header = readVorbisHeader(file.subarray(page));
            if (
                header?.channels !== first?.channels ||
                header?.sampleRate !== first?.sampleRate
            )
                return links;
        }
        const segments = file.subarray(page + 27, page + 27 + file[page + 26]);
        page += 27 + segments.length;
        for (const size of segments) page += size;
    }
    links.push(file.subarray(start));
    return links;
}

/**
 * Gets the length of one link of a chain in sample points, without decoding it.
 * The positions of its pages are only timestamps, since a stream can start late or have gaps.
 * So the points are counted from the sizes of the packets.
 */
function getLinkLength(link: Uint8Array) {
    let length = 0;
    let points = 0;
    let lastPosition = 0;
    let lastBlock = 0;
    let packet = 0;
    let page = 0;
    // The two block sizes are in the identification header, which starts the first page
    const blockSizes = link[27 + link[26] + 28];
    while (readBinaryString(link, 4, page) === "OggS") {
        const position = readLittleEndian(link, 4, page + 6);
        const segments = link.subarray(page + 27, page + 27 + link[page + 26]);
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
            if (link[packet] % 2 === 0) {
                const isLong = (link[packet] & 2) > 0;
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
 * Gets the length of an Ogg Vorbis stream in sample points, without decoding it.
 */
export function getVorbisLength(file: Uint8Array) {
    let total = 0;
    // Each link of a chain starts its positions over
    for (const link of splitLinks(file)) total += getLinkLength(link);
    return total;
}

/**
 * Decodes a whole Ogg Vorbis stream.
 * @returns One array per channel, or undefined if it can't be decoded. That includes a stream with only its headers,
 * which has no audio to lose but can't be decoded either, and every stream before stb-vorbis is ready.
 */
export function decodeVorbis(file: Uint8Array) {
    // Stb-vorbis decodes only the first link of a chain, so each one is decoded on its own
    const links = splitLinks(file);
    const parts = new Array<Float32Array[]>();
    for (const link of links) {
        try {
            const { channels } = StbVorbis.decode(link);
            if (parts.length > 0 && channels.length !== parts[0].length) break;
            // Stb-vorbis gives a read-only list, the arrays in it are ours to change
            parts.push([...channels]);
        } catch {
            // The error of stb-vorbis doesn't help, so the caller only says that the data can't be decoded.
            // A damaged later link ends the audio there, like a damaged stream that isn't chained.
            // The length still counts it, since getVorbisLength doesn't decode, so the rest of the sample is silent
            if (parts.length === 0) return undefined;
            break;
        }
    }
    // Stb-vorbis can decode a link longer than its length, when it ends before its last packet does.
    // So each link but the last takes its counted length, and the next one starts where getVorbisLength says
    const lengths = parts.map((p, i) =>
        i < parts.length - 1 ? getLinkLength(links[i]) : p[0].length
    );
    const channels =
        parts.length === 1
            ? parts[0]
            : parts[0].map((_, c) => {
                  const joined = new Float32Array(
                      lengths.reduce((sum, l) => sum + l, 0)
                  );
                  let offset = 0;
                  for (const [i, p] of parts.entries()) {
                      joined.set(p[c].subarray(0, lengths[i]), offset);
                      offset += lengths[i];
                  }
                  return joined;
              });
    for (const channel of channels) zeroNonFinite(channel);
    return channels;
}

/**
 * Resolves when Ogg Vorbis streams can be decoded.
 * @internal
 */
export const VORBIS_READY: Promise<void> = StbVorbis.ready;
