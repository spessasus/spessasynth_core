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
 * - `other` - data that core can't play, such as a stereo or damaged file, ADPCM or FLAC. It plays as silence.
 *
 * A sample can still play as silence when an Ogg Vorbis stream turns out to be damaged.
 * [Sample Data](../../docs/extra/sample-data.md) lists what the sound bank writers do with each format.
 *
 * @group Utilities
 */
export type AudioFileFormat = WaveFormat | "vorbis" | "other";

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
