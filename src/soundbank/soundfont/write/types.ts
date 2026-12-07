import type { IndexedByteArray } from "../../../utils/indexed_array";

/**
 * Returned structure containing extended SF2 chunks.
 */
export interface ExtendedSF2Chunks {
    /**
     * The PDTA part of the chunk.
     */
    pdta: IndexedByteArray;

    /**
     * The XDTA (https://github.com/spessasus/soundfont-proposals/blob/main/extended_limits.md) part of the chunk.
     */
    xdta: IndexedByteArray;
}

/**
 * Where a sample is in the smpl chunk.
 */
export interface SampleAddress {
    /**
     * Inclusive.
     */
    start: number;
    /**
     * Exclusive.
     */
    end: number;
    /**
     * SFe and compressed SF3 samples count in bytes and have relative loops, other samples count in sample data points.
     */
    inBytes: boolean;
    /**
     * The length in sample points: the points written, or the stored length of a container written unchanged.
     */
    length: number;
    /**
     * If the sample was written as one silent point, because its data can't be decoded or it has none.
     */
    silent: boolean;
    /**
     * The loop start to write: relative for SFe and compressed SF3 samples, otherwise in sample data points
     * from the start of smpl.
     */
    loopStart: number;
    /**
     * The loop end to write, like the loop start.
     */
    loopEnd: number;
}

/**
 * Write indexes for tracking writing a SoundFont file.
 */
export interface SoundFontWriteIndexes {
    /**
     * Generator start index.
     */
    gen: number;
    /**
     * Modulator start index.
     */
    mod: number;
    /**
     * Zone start index.
     */
    bag: number;
    /**
     * Preset/instrument start index.
     */
    hdr: number;
}

/**
 * The format a SoundFont writer writes. SFe is the bank model itself, SF2 follows the rules in sf2_compatibility.ts.
 * SF3 is SF2 with compressed samples.
 * @internal
 */
export type SoundFontWriteFormat = "sf2" | "sf3" | "sfe";
