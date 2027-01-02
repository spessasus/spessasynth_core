import type { RMIDInfoData } from "./types";
import type { RMIDInfoFourCC } from "../utils/types";

/**
 * The chunks of the RMIDI INFO list that hold each info field, in the order they are written.
 */
export const RMIDI_INFO_CHUNKS: Readonly<
    Record<keyof RMIDInfoData, readonly RMIDInfoFourCC[]>
> = {
    name: ["INAM"],
    // Note that there are two album chunks: IPRD and IALB
    // Spessasynth uses IPRD, but writes both
    album: ["IALB", "IPRD"],
    artist: ["IART"],
    genre: ["IGNR"],
    picture: ["IPIC"],
    copyright: ["ICOP"],
    creationDate: ["ICRD"],
    comment: ["ICMT"],
    engineer: ["IENG"],
    software: ["ISFT"],
    subject: ["ISBJ"],
    infoEncoding: ["IENC"],
    midiEncoding: ["MENC"]
};

/**
 * {@link RMIDI_INFO_CHUNKS} reversed: the info field by its chunk.
 */
export const RMIDI_INFO_FIELD_BY_CHUNK = new Map<string, keyof RMIDInfoData>([
    // Older RMIDIs written by spessasynth erroneously used ICRT instead of ICRD.
    ["ICRT", "creationDate"]
]);
for (const [field, chunks] of Object.entries(RMIDI_INFO_CHUNKS))
    for (const chunk of chunks)
        RMIDI_INFO_FIELD_BY_CHUNK.set(chunk, field as keyof RMIDInfoData);
