import { BasicSample } from "../basic_soundbank/basic_sample";
import { readLittleEndian } from "../../utils/byte_functions/little_endian";
import type { RIFFChunk } from "../../utils/riff_chunk";
import { SampleTypes } from "../enums";
import { SpessaLog } from "../../utils/loggin";

const W_FORMAT_TAG = {
    PCM: 0x01,
    ALAW: 0x6
} as const;

function readPCM(data: Uint8Array, bytesPerSample: number): Float32Array {
    const maxSampleValue = Math.pow(2, bytesPerSample * 8 - 1); // Max value for the sample
    const maxUnsigned = Math.pow(2, bytesPerSample * 8);

    let normalizationFactor;
    let isUnsigned = false;

    if (bytesPerSample === 1) {
        normalizationFactor = 128; // 8-bit is unsigned, 128 is the center
        isUnsigned = true;
    } else {
        normalizationFactor = maxSampleValue; // For 16-bit normalize from -32,768 to 32,767
    }
    const sampleLength = data.length / bytesPerSample;
    const sampleData = new Float32Array(sampleLength);
    // 16-bit PCM is decoded in BasicSample as s16le
    for (let i = 0; i < sampleData.length; i++) {
        // Read
        let sample = readLittleEndian(data, bytesPerSample, i * bytesPerSample);
        // Turn into signed
        if (isUnsigned) {
            // Normalize unsigned 8-bit sample
            sampleData[i] = (sample - 128) / normalizationFactor;
        } else {
            // Normalize signed sample
            if (sample >= maxSampleValue) {
                sample -= maxUnsigned;
            }
            sampleData[i] = sample / normalizationFactor;
        }
    }
    return sampleData;
}

function readALAW(data: Uint8Array, bytesPerSample: number): Float32Array {
    const sampleLength = data.length / bytesPerSample;
    const sampleData = new Float32Array(sampleLength);
    for (let i = 0; i < sampleData.length; i++) {
        // Read
        const input = readLittleEndian(
            data,
            bytesPerSample,
            i * bytesPerSample
        );

        // https://en.wikipedia.org/wiki/G.711#A-law
        // Re-toggle toggled bits
        let sample = input ^ 0x55;

        // Remove sign bit
        sample &= 0x7f;

        // Extract exponent
        const exponent = sample >> 4;
        // Extract mantissa
        let mantissa = sample & 0xf;
        if (exponent > 0) {
            mantissa += 16; // Add leading '1', if exponent > 0
        }

        mantissa = (mantissa << 4) + 0x8;
        if (exponent > 1) {
            mantissa = mantissa << (exponent - 1);
        }

        const s16sample = input > 127 ? mantissa : -mantissa;

        // Convert to float
        sampleData[i] = s16sample / 32_768;
    }
    return sampleData;
}

export class DLSSample extends BasicSample {
    protected wFormatTag: number;
    protected bytesPerSample: number;

    /**
     * @param name
     * @param rate
     * @param pitch
     * @param pitchCorrection
     * @param loopStart sample data points
     * @param loopEnd sample data points
     * @param dataChunk
     * @param wFormatTag
     * @param bytesPerSample
     */
    public constructor(
        name: string,
        rate: number,
        pitch: number,
        pitchCorrection: number,
        loopStart: number,
        loopEnd: number,
        dataChunk: RIFFChunk,
        wFormatTag: number,
        bytesPerSample: number
    ) {
        super(
            name,
            rate,
            pitch,
            pitchCorrection,
            SampleTypes.monoSample,
            loopStart,
            loopEnd
        );
        this.wFormatTag = wFormatTag;
        this.bytesPerSample = bytesPerSample;
        this.rawData = dataChunk.data;
        this.cachedLength = Math.floor(dataChunk.data.length / bytesPerSample);
        // 16-bit is the most common and copied back unchanged when writing. Other formats are given out decoded
        this.form =
            wFormatTag === W_FORMAT_TAG.PCM && bytesPerSample === 2
                ? "s16le"
                : "float32";
    }

    protected decodeRawData(data: Uint8Array) {
        if (this.form !== "float32") return super.decodeRawData(data);
        switch (this.wFormatTag) {
            default: {
                SpessaLog.warn(
                    `Failed to decode sample. Unknown wFormatTag: ${this.wFormatTag}`
                );
                return new Float32Array(data.length / this.bytesPerSample);
            }

            case W_FORMAT_TAG.PCM: {
                return readPCM(data, this.bytesPerSample);
            }

            case W_FORMAT_TAG.ALAW: {
                return readALAW(data, this.bytesPerSample);
            }
        }
    }
}
