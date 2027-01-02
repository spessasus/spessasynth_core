import { IndexedByteArray } from "../../../utils/indexed_array";
import {
    readLittleEndian,
    readLittleEndianIndexed,
    signedInt8
} from "../../../utils/byte_functions/little_endian";
import { SpessaLog } from "../../../utils/loggin";
import {
    readBinaryString,
    readBinaryStringIndexed
} from "../../../utils/byte_functions/string";
import { BasicSample } from "../../basic_soundbank/basic_sample";
import { ConsoleColors } from "../../../utils/other";
import type { SampleType } from "../../enums";
import type { RIFFChunk } from "../../../utils/riff_chunk";
import type { SoundBankLoadOptions } from "../../types";
import * as AudioFiles from "../../../utils/audio_files/audio_files";

/**
 * Samples.ts
 * purpose: parses soundfont samples
 */

export const SF3_BIT_FLAG = 0x10;
export const ROM_BIT_FLAG = 0x80_00;

/**
 * A sample read from a SoundFont file.
 * The data is given by readSample, in the form the file stores it.
 */
export class SoundFontSample extends BasicSample {
    /**
     * Linked sample index for retrieving linked samples in sf2
     */
    public linkedSampleIndex: number;

    /**
     * Creates a sample
     * @param sampleName
     * @param sampleRate
     * @param samplePitch
     * @param samplePitchCorrection
     * @param linkedSampleIndex
     * @param sampleType
     * @param loopStart relative to the sample start, in sample points
     * @param loopEnd relative to the sample start, in sample points
     */
    public constructor(
        sampleName: string,
        sampleRate: number,
        samplePitch: number,
        samplePitchCorrection: number,
        linkedSampleIndex: number,
        sampleType: SampleType,
        loopStart: number,
        loopEnd: number
    ) {
        super(
            sampleName,
            sampleRate,
            samplePitch,
            samplePitchCorrection,
            sampleType,
            loopStart,
            loopEnd
        );
        this.linkedSampleIndex = linkedSampleIndex;
    }

    public getLinkedSample(samplesArray: SoundFontSample[]) {
        if (this.linkedSample || !this.isLinked) {
            return;
        }
        const linked = samplesArray[this.linkedSampleIndex];
        if (linked) {
            // Check for corrupted files (like FluidR3_GM.sf2 that link EVERYTHING to a single sample)
            if (linked.linkedSample) {
                SpessaLog.info(
                    `%cInvalid linked sample for ${this.name}: ${linked.name} is already linked to ${linked.linkedSample.name}`,
                    ConsoleColors.warn
                );
                this.unlinkSample();
            } else if (linked === this) {
                // Testcase: pc98_ym2608.sf2
                SpessaLog.info(
                    `%cInvalid linked sample for ${this.name}: linked to itself.`,
                    ConsoleColors.warn
                );
                this.unlinkSample();
            } else if (samplesArray[linked.linkedSampleIndex] === this) {
                this.setLinkedSample(linked, this.sampleType);
            } else {
                // A pair needs both links, otherwise this one could take the partner of another sample
                SpessaLog.info(
                    `%cInvalid linked sample for ${this.name}: ${linked.name} doesn't link back to it.`,
                    ConsoleColors.warn
                );
                this.unlinkSample();
            }
        } else {
            // Log as info because it's common and not really dangerous
            SpessaLog.info(
                `%cInvalid linked sample for ${this.name}. Setting to mono.`,
                ConsoleColors.warn
            );
            this.unlinkSample();
        }
    }
}

/**
 * Reads the samples from the shdr chunk
 * @param sampleHeadersChunk The shdr chunk of pdta.
 * @param smplData The sample data, from the start of the smpl chunk. In an SFe file it must end with the chunk.
 * @param options The load options of the bank.
 * @param sfe If the file is an SFe file, with its samples in containers.
 * @param extension The shdr chunk of xdta, with the same amount of records.
 */
export function readSamples(
    sampleHeadersChunk: RIFFChunk,
    smplData: IndexedByteArray | Float32Array,
    options: SoundBankLoadOptions,
    sfe: boolean,
    extension?: RIFFChunk
): SoundFontSample[] {
    const samples: SoundFontSample[] = [];
    // The last record (EOS) is not a sample
    const end = sampleHeadersChunk.data.length - 46;
    while (sampleHeadersChunk.data.currentIndex < end) {
        samples.push(
            readSample(
                sampleHeadersChunk.data,
                smplData,
                options,
                sfe,
                extension?.data
            )
        );
    }
    // Link samples
    for (const s of samples) s.getLinkedSample(samples);

    return samples;
}

/**
 * Reads it into a sample
 */
function readSample(
    sampleHeaderData: IndexedByteArray,
    smplData: IndexedByteArray | Float32Array,
    options: SoundBankLoadOptions,
    sfe: boolean,
    extension?: IndexedByteArray
): SoundFontSample {
    const headerIndex = sampleHeaderData.currentIndex;
    // Read the sample name
    let sampleName = readBinaryStringIndexed(sampleHeaderData, 20);
    // The xdta half continues only a full name, a zero byte ends it (SFe 4.0, section 5.5)
    if (extension && sampleName.length === 20) {
        sampleName += readBinaryString(extension, 20, headerIndex);
    }

    // Read the sample start index
    let sampleStartIndex = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the sample end index
    let sampleEndIndex = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the sample looping start index
    let sampleLoopStartIndex = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the sample looping end index
    let sampleLoopEndIndex = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the sample rate
    const sampleRate = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the original sample pitch
    let samplePitch = sampleHeaderData[sampleHeaderData.currentIndex++];
    if (samplePitch > 127) {
        // If it's out of range, then default to 60
        samplePitch = 60;
    }

    // Read the sample pitch correction
    const samplePitchCorrection = signedInt8(
        sampleHeaderData[sampleHeaderData.currentIndex++]
    );

    // Read the link to the other channel
    let sampleLink = readLittleEndianIndexed(sampleHeaderData, 2);
    const flags = readLittleEndianIndexed(sampleHeaderData, 2);

    // The other formats know the length from the data
    let sampleLength: number | undefined;
    // Xdta extends sample indexes
    if (extension) {
        sampleLink |= readLittleEndian(extension, 2, headerIndex + 42) << 16;
        if (sfe) {
            sampleStartIndex +=
                readLittleEndian(extension, 4, headerIndex + 20) *
                0x1_00_00_00_00;
            sampleEndIndex +=
                readLittleEndian(extension, 4, headerIndex + 24) *
                0x1_00_00_00_00;
            sampleLength = readLittleEndian(extension, 4, headerIndex + 36);
        }
    }

    // Three data types in SoundFont files:
    // SF2 (s16le)
    // SF3 (vorbis)
    // SF2Pack (entire smpl vorbis)
    const isFloat = !(smplData instanceof IndexedByteArray);
    // Read sf3
    // https://www.fluidsynth.org/wiki/SoundFont3Format
    // SFe ignores the flag, it's always "compressed" (containerized)
    const compressed = !sfe && !isFloat && (flags & SF3_BIT_FLAG) > 0;
    // The sample is in the ROM of a sound card. Its addresses may be inside smpl, but they mean the ROM,
    // So it becomes an ordinary sample of zeros (SFe 4.0, section 9.2). A compressed sample is always in the file
    const isROM = !sfe && !compressed && (flags & ROM_BIT_FLAG) > 0;
    // SF3 and SFe loop points are already relative to the sample start
    if (!sfe && !compressed) {
        // A point before the sample start becomes 0,
        // Since the bank can be saved as SFe, which can't store it
        sampleLoopStartIndex = Math.max(
            0,
            sampleLoopStartIndex - sampleStartIndex
        );
        sampleLoopEndIndex = Math.max(0, sampleLoopEndIndex - sampleStartIndex);
    }
    const sample = new SoundFontSample(
        sampleName,
        sampleRate,
        samplePitch,
        samplePitchCorrection,
        sampleLink,
        (flags & ~(SF3_BIT_FLAG | ROM_BIT_FLAG)) as SampleType,
        sampleLoopStartIndex,
        sampleLoopEndIndex
    );

    if (sampleRate === 0) {
        SpessaLog.warn(`Sample ${sampleName} is invalid: Sample rate is 0 Hz.`);
    }
    // SFe and SF3 store whole files with their offsets in bytes, the others store sample points
    let data: Int16Array | Uint8Array | Float32Array;
    if (isROM) {
        SpessaLog.warn(
            `Sample ${sampleName} plays as silence: It is in the ROM of a sound card.`
        );
        data = new Int16Array(0);
    } else if (isFloat || sfe || compressed) {
        data = smplData.subarray(sampleStartIndex, sampleEndIndex);
    } else {
        const { buffer, byteOffset, length } = smplData;
        data = new Int16Array(
            buffer,
            byteOffset,
            Math.floor(length / 2)
        ).subarray(sampleStartIndex, sampleEndIndex);
    }
    // Points past the end of the smpl chunk are 0, and the sample keeps its length (SFe 4.0, sections 9.2 and 9.3).
    // The zeros are added here because 16-bit points are always as long as the sample. So loading without
    // Sample data allocates them too, each such sample its own, and a failed allocation leaves a sample of length 0,
    // Not of its full length. That is kept, since only a broken file has that many and no known bank does
    const fullLength = Math.max(0, sampleEndIndex - sampleStartIndex);
    if (data instanceof Int16Array && data.length < fullLength) {
        try {
            const padded = new Int16Array(fullLength);
            padded.set(data);
            data = padded;
        } catch {
            // A broken end can ask for more memory than there is. Only this sample is lost then, not the bank
            SpessaLog.warn(
                `Sample ${sampleName} plays as silence: its ${fullLength} points don't fit in memory.`
            );
            data = new Int16Array(0);
        }
    }
    // A container that doesn't lie within the smpl chunk plays as silence (SFe 4.0, section 6.3).
    // Its bytes inside the chunk are dropped, since the decoder could play the cut container, and a saved file then would
    if (
        sfe &&
        (sampleStartIndex > sampleEndIndex || sampleEndIndex > smplData.length)
    ) {
        SpessaLog.warn(
            `Sample ${sampleName} is invalid: Data is not inside the smpl chunk.`
        );
        data = new Uint8Array(0);
        // A writer must not store a length longer than the container
        sampleLength = 0;
    }
    if (options.sampleData && options.copySampleData) data = data.slice();

    if (data instanceof Float32Array) {
        // SF2Pack, decoded during load time
        sample.setAudioData(data, sampleRate);
    } else if (data instanceof Int16Array) {
        sample.setRawData(data);
    } else {
        // Raw data is kept as it is, even an empty SF3 stream. That one plays as silence, and SF3 and SFe store it
        // Unchanged, which SFe 4.0 allows for a container that was read from a file (section 6.3).
        // Only SFe stores the length, SF3 gets it from the data
        const length = sampleLength ?? AudioFiles.getLength(data) ?? 0;
        // The reason is logged again when it's played. A bank loaded without sample data drops it on purpose
        if (options.sampleData && data.length > 0) {
            if (AudioFiles.getFormat(data) === "other")
                SpessaLog.warn(
                    `Sample ${sampleName} plays as silence: Core can't play its data.`
                );
            else if (sampleLength === undefined && length === 0)
                SpessaLog.warn(
                    `Sample ${sampleName} plays as silence: Its data has no sample points that core can read.`
                );
        }
        sample.setRawData(data, length);
    }
    if (!options.sampleData) sample.releaseData();
    return sample;
}
