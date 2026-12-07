import { RIFFChunk } from "../../utils/riff_chunk";
import {
    readLittleEndianIndexed,
    signedInt16,
    writeDword,
    writeWord
} from "../../utils/byte_functions/little_endian";
import { GeneratorTypes } from "../enums";
import { DLSVerifier } from "./dls_verifier";
import { IndexedByteArray } from "../../utils/indexed_array";
import type { BasicZone } from "../basic_soundbank/basic_zone";
import { type BasicSample } from "../basic_soundbank/basic_sample";
import type { BasicInstrumentZone } from "../basic_soundbank/basic_instrument_zone";
import { type DLSLoopType, DLSLoopTypes } from "./enums";
import { SpessaLog } from "../../utils/loggin";

const WSMP_SIZE = 20;
const WSMP_LOOP_SIZE = 16;

export interface DLSLoop {
    loopType: DLSLoopType;
    /**
     * Specifies the start point of the loop in samples as an absolute offset from the beginning of the
     * data in the <data-ck> subchunk of the <wave-list> wave file chunk.
     */
    loopStart: number;
    /**
     * Specifies the length of the loop in samples.
     */
    loopLength: number;
}

export class WaveSample extends DLSVerifier {
    /**
     * Specifies the gain to be applied to this sample in 32 bit relative gain units.
     * Each unit of gain represents 1/655360 dB.
     */
    public gain = 0;
    /**
     * Specifies the MIDI note which will replay the sample at original pitch. This value ranges
     * from 0 to 127 (a value of 60 represents Middle C, as defined by the MIDI specification).
     */
    public unityNote = 60;
    /**
     * Specifies the tuning offset from the usUnityNote in 16 bit relative pitch. (cents)
     */
    public fineTune = 0;
    /**
     * Specifies the number (count) of <wavesample-loop> records that are contained in the
     * <wsmp-ck> chunk. The <wavesample-loop> records are stored immediately following the
     * cSampleLoops data field. One shot sounds will have the cSampleLoops field set to 0.
     * Looped sounds will have the cSampleLoops field set to 1. Values greater than 1 are not yet
     * defined at this time.
     */
    public loops = new Array<DLSLoop>();

    /**
     * Specifies flag options for the digital audio sample.
     * Default to F_WSMP_NO_COMPRESSION,
     * according to all DLS files I have.
     */
    public fulOptions = 2;

    public static copyFrom(inputWaveSample: WaveSample) {
        const outputWaveSample = new WaveSample();
        outputWaveSample.unityNote = inputWaveSample.unityNote;
        outputWaveSample.gain = inputWaveSample.gain;
        outputWaveSample.fineTune = inputWaveSample.fineTune;
        outputWaveSample.loops = inputWaveSample.loops.map((l) => {
            return { ...l };
        });
        outputWaveSample.fulOptions = inputWaveSample.fulOptions;
        return outputWaveSample;
    }

    public static read(chunk: RIFFChunk) {
        this.verifyHeader(chunk, "wsmp");
        const waveSample = new WaveSample();
        // CbSize
        const cbSize = readLittleEndianIndexed(chunk.data, 4);
        if (cbSize !== WSMP_SIZE) {
            SpessaLog.warn(
                `Wsmp cbSize mismatch: got ${cbSize}, expected ${WSMP_SIZE}.`
            );
        }
        waveSample.unityNote = readLittleEndianIndexed(chunk.data, 2);
        // SFineTune
        waveSample.fineTune = signedInt16(
            chunk.data[chunk.data.currentIndex++],
            chunk.data[chunk.data.currentIndex++]
        );

        // LGain: Each unit of gain represents 1/655360 dB
        waveSample.gain = readLittleEndianIndexed(chunk.data, 4) | 0;
        waveSample.fulOptions = readLittleEndianIndexed(chunk.data, 4);

        // Read loop count (always one or zero)
        const loopsAmount = readLittleEndianIndexed(chunk.data, 4);
        if (loopsAmount === 0) {
            // No loop
        } else {
            const cbSize = readLittleEndianIndexed(chunk.data, 4);
            if (cbSize !== WSMP_LOOP_SIZE) {
                SpessaLog.warn(
                    `CbSize for loop in wsmp mismatch. Expected ${WSMP_LOOP_SIZE}, got ${cbSize}.`
                );
            }
            // Loop type: loop normally or loop until release (like soundfont)
            const loopType = readLittleEndianIndexed(
                chunk.data,
                4
            ) as DLSLoopType; // Why is it long?
            const loopStart = readLittleEndianIndexed(chunk.data, 4);
            const loopLength = readLittleEndianIndexed(chunk.data, 4);
            waveSample.loops.push({
                loopStart,
                loopLength,
                loopType
            });
        }
        return waveSample;
    }

    public static fromSFSample(sample: BasicSample) {
        const waveSample = new WaveSample();
        waveSample.unityNote = sample.originalKey;
        waveSample.fineTune = sample.pitchCorrection;
        const loop = this.getLoop(
            sample.loopStart,
            sample.loopEnd,
            DLSLoopTypes.forward
        );
        if (loop) waveSample.loops.push(loop);
        return waveSample;
    }

    public static fromSFZone(zone: BasicInstrumentZone) {
        const waveSample = new WaveSample();
        waveSample.unityNote = zone.getGenerator(
            GeneratorTypes.overridingRootKey,
            zone.sample.originalKey
        );

        // A lot of sound banks like to set scale tuning to 0 in drums and keep the key at 60
        // Since we implement scale tuning via a dls articulator and fluid doesn't support these,
        // Change the root key here
        if (
            zone.getGenerator(GeneratorTypes.scaleTuning, 100) === 0 &&
            zone.keyRange.max - zone.keyRange.min === 0
        ) {
            waveSample.unityNote = zone.keyRange.min;
        }

        /*
         Note: this may slightly change the generators themselves when doing SF -> DLS -> SF, but the tuning remains the same
         Testcase: Helicopter from GeneralUser-GS v2.0.1
         It sets coarse -13 fine 2 which is a total of -1298 cents
         This then gets converted into -12 coarse and -98 tune which is still correct!
        */
        waveSample.fineTune = zone.fineTuning + zone.sample.pitchCorrection;
        const attenuationCb = zone.getGenerator(
            GeneratorTypes.initialAttenuation,
            0
        );
        // Gain is stored as a 32-bit value, shift here
        waveSample.gain = -attenuationCb << 16;
        const loopingMode = zone.getGenerator(GeneratorTypes.sampleModes, 0);
        // Don't add loops unless needed: 1 and 3 loop, 2 (start on release) and unknown values do not.
        // DLS has no alternating loop (SFe sampleModes 4), so it becomes a forward loop like in SF2 (SFe 4.0, section 9.1)
        if (loopingMode === 1 || loopingMode === 3 || loopingMode === 4) {
            // Make sure to get offsets
            const loopStart =
                zone.sample.loopStart +
                zone.getGenerator(GeneratorTypes.startloopAddrsOffset, 0) +
                zone.getGenerator(
                    GeneratorTypes.startloopAddrsCoarseOffset,
                    0
                ) *
                    32_768;
            const loopEnd =
                zone.sample.loopEnd +
                zone.getGenerator(GeneratorTypes.endloopAddrsOffset, 0) +
                zone.getGenerator(GeneratorTypes.endloopAddrsCoarseOffset, 0) *
                    32_768;
            let dlsLoopType: DLSLoopType;
            switch (loopingMode) {
                default: {
                    // Forward loop, for 1 and 4
                    dlsLoopType = 0;
                    break;
                }

                case 3: {
                    // Loop until release
                    dlsLoopType = 1;
                }
            }
            const loop = this.getLoop(loopStart, loopEnd, dlsLoopType);
            if (loop) waveSample.loops.push(loop);
        }
        return waveSample;
    }

    /**
     * Makes a loop that plays the same as the given points do in the synthesizer.
     * DLS stores the points as unsigned numbers, so a point before the sample start becomes 0,
     * and points in reverse order are swapped.
     * @param start The loop start in sample points.
     * @param end The loop end in sample points, exclusive.
     * @param loopType The type of the loop.
     * @returns The loop, or undefined for a loop of length 0, which the synthesizer doesn't play.
     */
    private static getLoop(start: number, end: number, loopType: DLSLoopType) {
        const a = Math.max(0, start);
        const b = Math.max(0, end);
        if (a === b) return undefined;
        return {
            loopType,
            loopStart: Math.min(a, b),
            loopLength: Math.abs(b - a)
        };
    }

    /**
     * Converts the wsmp data into an SF zone.
     */
    public toSFZone(zone: BasicZone, sample: BasicSample) {
        let loopingMode = 0;
        const loop = this.loops[0];
        if (loop) {
            loopingMode = loop.loopType === DLSLoopTypes.loopAndRelease ? 3 : 1;
        }
        if (loopingMode !== 0) {
            zone.setGenerator(GeneratorTypes.sampleModes, loopingMode);
        }

        // Convert to signed and turn into attenuation (invert)
        const wsmpGain16 = this.gain >> 16;
        const wsmpAttenuation = -wsmpGain16;
        if (wsmpAttenuation !== 0) {
            zone.setGenerator(
                GeneratorTypes.initialAttenuation,
                wsmpAttenuation
            );
        }

        // Correct tuning
        zone.fineTuning = this.fineTune - sample.pitchCorrection;

        // Correct the key if needed
        if (this.unityNote !== sample.originalKey) {
            zone.setGenerator(GeneratorTypes.overridingRootKey, this.unityNote);
        }
        // Correct loop if needed
        if (loop) {
            const diffStart = loop.loopStart - sample.loopStart;
            const loopEnd = loop.loopStart + loop.loopLength;
            const diffEnd = loopEnd - sample.loopEnd;
            if (diffStart !== 0) {
                const fine = diffStart % 32_768;
                zone.setGenerator(GeneratorTypes.startloopAddrsOffset, fine);
                // Coarse generator uses 32768 samples per step
                const coarse = Math.trunc(diffStart / 32_768);
                if (coarse !== 0) {
                    zone.setGenerator(
                        GeneratorTypes.startloopAddrsCoarseOffset,
                        coarse
                    );
                }
            }
            if (diffEnd !== 0) {
                const fine = diffEnd % 32_768;
                zone.setGenerator(GeneratorTypes.endloopAddrsOffset, fine);
                // Coarse generator uses 32768 samples per step
                const coarse = Math.trunc(diffEnd / 32_768);
                if (coarse !== 0) {
                    zone.setGenerator(
                        GeneratorTypes.endloopAddrsCoarseOffset,
                        coarse
                    );
                }
            }
        }
    }

    public write() {
        const wsmpData = new IndexedByteArray(
            WSMP_SIZE + this.loops.length * WSMP_LOOP_SIZE
        );
        // CbSize
        writeDword(wsmpData, WSMP_SIZE);
        writeWord(wsmpData, this.unityNote);
        writeWord(wsmpData, this.fineTune);
        writeDword(wsmpData, this.gain);
        writeDword(wsmpData, this.fulOptions);
        // CSampleLoops
        writeDword(wsmpData, this.loops.length);
        for (const loop of this.loops) {
            writeDword(wsmpData, WSMP_LOOP_SIZE);
            writeDword(wsmpData, loop.loopType);
            writeDword(wsmpData, loop.loopStart);
            writeDword(wsmpData, loop.loopLength);
        }
        return RIFFChunk.write("wsmp", wsmpData);
    }
}
