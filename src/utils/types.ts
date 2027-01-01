import type { WAVFourCC } from "./riff_chunk";

/**
 * The formats {@link AudioFiles.writeWAV} can write.
 * - `u8` - unsigned 8-bit integers
 * - `s16le` - signed 16-bit integers
 * - `s24le` - signed 24-bit integers
 * - `f32le` - 32-bit floats
 *
 * @group Utilities
 */
export type WaveWriteFormat = "u8" | "s16le" | "s24le" | "f32le";

/**
 * The formats {@link AudioFiles.readWAV} can read, and that samples play in. These are the ones of {@link WaveWriteFormat} and:
 * - `s32le` - signed 32-bit integers
 * - `f64le` - 64-bit floats
 * - `alaw` - 8-bit A-law, found in some DLS files
 *
 * @group Utilities
 */
export type WaveFormat = WaveWriteFormat | "s32le" | "f64le" | "alaw";

/**
 * How the raw data of a sample stores its audio, as {@link AudioFiles.getFormat} reads it from the headers.
 * - one of {@link WaveFormat} - 16-bit points (`s16le`) or a mono WAV file in that format
 * - `vorbis` - a mono Ogg Vorbis stream
 * - `flac` - a mono FLAC stream with 8, 16 or 24 bits
 * - `other` - data that core can't play, such as a stereo or damaged file, ADPCM or MP3. It plays as silence.
 *
 * A sample can still play as silence when a compressed stream turns out to be damaged.
 * [Sample Data](../../docs/extra/sample-data.md) lists what the sound bank writers do with each format.
 *
 * @group Utilities
 */
export type AudioFileFormat = WaveFormat | "vorbis" | "flac" | "other";

/**
 * Options for writing a WAVE file.
 *
 * @group Utilities
 */
export interface WaveWriteOptions {
    /**
     * The format of the written audio. A format that can only be read is written as the closest one:
     * A-law becomes `s16le`, 32-bit integers and 64-bit floats become `f32le`.
     */
    format: WaveFormat;
    /**
     * If true, the gain of the entire song will be adjusted,
     * so the loudest sample (by absolute value) becomes the largest value of the format. Recommended.
     * Without it, the values are kept, and the ones that don't fit the format are limited.
     */
    normalizeAudio: boolean;
    /**
     * The loop start, in sample points. Undefined if no loop should be written.
     * The loop is written using the `cue ` chunk.
     */
    loopStart?: number;
    /**
     * The loop end, in sample points. _Exclusive_. Undefined if no loop should be written.
     */
    loopEnd?: number;
    /**
     * The metadata to write into the file.
     *
     * The metadata uses the `INFO` chunk to write the information.
     * It is encoded with `utf-8`
     */
    metadata: Partial<WaveMetadata>;
}

/**
 * The result of reading a WAVE file with {@link AudioFiles.readWAV}.
 * The fields have the same names as in {@link WaveWriteOptions}, so it can be passed to {@link AudioFiles.writeWAV} as the options.
 *
 * @group Utilities
 */
export interface WaveReadResult {
    /**
     * The PCM audio data, one array per channel.
     */
    audioData: Float32Array[];
    /**
     * The sample rate, in Hertz.
     */
    sampleRate: number;
    /**
     * The format the audio had in the file.
     */
    format: WaveFormat;
    /**
     * The loop start, in sample points. Undefined if the file has no loop.
     */
    loopStart?: number;
    /**
     * The loop end, in sample points. _Exclusive_. Undefined if the file has no loop.
     */
    loopEnd?: number;
    /**
     * The metadata of the file, only the fields it has.
     */
    metadata: Partial<WaveMetadata>;
}

/**
 * Metadata of a WAVE file.
 *
 * @group Utilities
 */
export interface WaveMetadata {
    /**
     * The song's title.
     * This writes to the `INAM` chunk.
     */
    title: string;
    /**
     * The song's artist.
     * This writes to the `IART` chunk.
     */
    artist: string;
    /**
     * The song's album.
     * This writes to the `IPRD` chunk.
     */
    album: string;
    /**
     * The song's genre.
     * This writes to the `IGNR` chunk.
     */
    genre: string;
}

/**
 * RIFF Four Character Codes found in all sound bank formats.
 *
 * @group Utilities.FourCC
 */
export type GenericBankInfoFourCC =
    "INAM" | "ICRD" | "IENG" | "IPRD" | "ICOP" | "ICMT" | "ISFT";
/**
 * RIFF Four Character Codes found in SF2 INFO chunk.
 *
 * @group Utilities.FourCC
 */
export type SF2InfoFourCC =
    | GenericBankInfoFourCC
    | "ifil"
    | "isng"
    | "irom"
    | "iver"
    | "DMOD"
    | "LIST"
    | "CURV"
    | "XMOD";
/**
 * RIFF Four Character Codes found in the SF2 structure.
 *
 * @group Utilities.FourCC
 */
export type SF2ChunkFourCC =
    | "pdta"
    | "xdta"
    | "sdta"
    | "smpl"
    | "sm24"
    | "phdr"
    | "pbag"
    | "pmod"
    | "pgen"
    | "inst"
    | "ibag"
    | "imod"
    | "igen"
    | "shdr";
/**
 * RIFF Four Character Codes found in the DLS INFO chunk.
 *
 * @group Utilities.FourCC
 */
export type DLSInfoFourCC = GenericBankInfoFourCC | "ISBJ";
/**
 * RIFF Four Character Codes found in the DLS structure.
 *
 * @group Utilities.FourCC
 */
export type DLSChunkFourCC =
    | WAVFourCC
    | "DLS "
    | "dlid"
    | "cdl "
    | "ptbl"
    | "vers"
    | "colh"
    | "wvpl"
    | "wsmp"
    | "data"
    | "lart"
    | "lar2"
    | "art2"
    | "art1"
    | "lrgn"
    | "rgnh"
    | "wlnk"
    | "lins"
    | "ins "
    | "insh"
    | "rgn "
    | "rgn2"
    // Proprietary MobileBAE instrument aliasing chunk
    | "pgal";
/**
 * A simple range interface.
 *
 * @group Sound Banks.Zones
 */
export interface GenericRange {
    /**
     * The minimum value.
     */
    min: number;
    /**
     * The maximum value.
     */

    max: number;
}

/**
 * RIFF Four Character Codes found in the RMIDI INFO chunk.
 *
 * @group Utilities.FourCC
 */
export type RMIDInfoFourCC =
    // Name
    | "INAM"
    // Album
    | "IPRD"
    // Album two
    | "IALB"
    // Artist
    | "IART"
    // Genre
    | "IGNR"
    // Picture
    | "IPIC"
    // Copyright
    | "ICOP"
    // Creation date
    | "ICRD"
    // Creation date (old spessasynth)
    | "ICRT"
    // Comment
    | "ICMT"
    // Engineer
    | "IENG"
    // Software
    | "ISFT"
    // Subject
    | "ISBJ"
    // Info encoding
    | "IENC"
    // MIDI encoding
    | "MENC"
    // Bank offset
    | "DBNK";
/**
 * An array-like type that can hold System Exclusive message data.
 *
 * @group MIDI.Protocol
 */
export type SysExAcceptedArray =
    number[] | Uint8Array | Int8Array | Uint8ClampedArray;
