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

    public getLinkedSample(samplesArray: BasicSample[]) {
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
            } else {
                this.setLinkedSample(linked, this.sampleType);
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
 * @param smplData The sample data, from the start of the smpl chunk.
 * @param options The load options of the bank.
 * @param sfe If the file is an SFe file.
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
    const sampleStartIndex = readLittleEndianIndexed(sampleHeaderData, 4);

    // Read the sample end index
    const sampleEndIndex = readLittleEndianIndexed(sampleHeaderData, 4);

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
    // Xdta extends sample indexes
    if (extension) {
        sampleLink |= readLittleEndian(extension, 2, headerIndex + 42) << 16;
    }
    const flags = readLittleEndianIndexed(sampleHeaderData, 2);

    // Three data types in SoundFont files:
    // SF2 (s16le)
    // SF3 (vorbis)
    // SF2Pack (entire smpl vorbis)
    const isFloat = !(smplData instanceof IndexedByteArray);
    // Read sf3
    // https://github.com/FluidSynth/fluidsynth/wiki/SoundFont3Format
    const compressed = !isFloat && (flags & SF3_BIT_FLAG) > 0;
    // SF3 loop points are already relative to the sample start
    if (!compressed) {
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
        // Remove the compression flag. SFe ignores the ROM flag too, SF2 keeps it for other players
        (flags & ~(SF3_BIT_FLAG | (sfe ? ROM_BIT_FLAG : 0))) as SampleType,
        sampleLoopStartIndex,
        sampleLoopEndIndex
    );

    if (sampleRate === 0) {
        SpessaLog.warn(`Sample ${sampleName} is invalid: Sample rate is 0 Hz.`);
    }

    // SF3 offsets are in bytes, the others in sample points
    const pointSize = compressed || isFloat ? 1 : 2;
    let data = smplData.subarray(
        sampleStartIndex * pointSize,
        sampleEndIndex * pointSize
    );
    // The data is kept as it is and written back unchanged when saving
    if (options.sampleData && options.copySampleData) data = data.slice();
    if (data instanceof Float32Array) {
        // SF2Pack, decoded during load time
        sample.setStoredData({ form: "float32", data });
    } else {
        sample.setStoredData({ form: compressed ? "vorbis" : "s16le", data });
    }
    // A stream without valid pages is decoded here to get the same length as with sample data
    if (!options.sampleData) sample.releaseData();
    return sample;
}
