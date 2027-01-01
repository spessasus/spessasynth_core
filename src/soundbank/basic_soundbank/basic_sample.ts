import { type SampleType, SampleTypes } from "../enums";
import type { BasicInstrument } from "./basic_instrument";
import type { SampleRawData } from "../types";
import { SpessaLog } from "../../utils/loggin";
import { decodeRawData } from "../sample_data";
import { DECODING_HINT } from "../../utils/audio_files/audio_files";

// The library treats a sample without data like one whose data can't be decoded. Only the messages differ
const decodingError = (name: string) =>
    `Sample decoding error in "${name}". ${DECODING_HINT}`;
const noDataError = (name: string) =>
    `Sample "${name}" has no audio data. It was loaded without sample data or its data was released.`;

/**
 * A basic sample represents a single audio sample with associated parameters.
 *
 * Its data is either raw data, as a file stores it, or new audio.
 * [Sample Data](../../../docs/extra/sample-data.md) explains the states of a sample, the formats of raw data,
 * which of them play, and what each writer does with them.
 *
 * @group Sound Banks.Samples
 */
export class BasicSample {
    /**
     * The sample's name.
     */
    public name: string;

    /**
     * The sample rate of the sample, in Hertz.
     */
    public sampleRate: number;

    /**
     * The MIDI note number of the recorded pitch for this sample.
     */
    public originalKey: number;

    /**
     * The pitch correction to apply in cents. It can be negative.
     */
    public pitchCorrection: number;

    /**
     * The other linked sample of the stereo pair. `undefined` if the sample has no link.
     */
    public linkedSample?: BasicSample;

    /**
     * The type of the sample, as defined per SF2 specification:
     *
     * > The value in sfSampleType is an enumeration with eight defined values: monoSample = 1, rightSample = 2, leftSample = 4,
     * > linkedSample = 8, RomMonoSample = 32769, RomRightSample = 32770, RomLeftSample = 32772, and
     * > RomLinkedSample = 32776. It can be seen that this is encoded such that bit 15 of the 16 bit value is set if the sample is in
     * > ROM, and reset if it is included in the SoundFont compatible bank. The four LS bits of the word are then exclusively set
     * > indicating mono, left, right, or linked.
     *
     * > **Warning**
     * >
     * > Do not change this value directly. Use {@link BasicSample.setSampleType},
     * > {@link BasicSample.setLinkedSample} or {@link BasicSample.unlinkSample} instead.
     */
    public sampleType: SampleType;

    /**
     * The sample's loop start index, _inclusive_.
     * In sample data points, relative to the start of the sample.
     *
     * Minimum allowed value is 0.
     */
    public loopStart: number;

    /**
     * The sample's loop end index, _exclusive_.
     * In sample data points, relative to the start of the sample.
     *
     * Maximum allowed value is the sample data length.
     */
    public loopEnd: number;
    /**
     * Sample's linked instruments (the instruments that use it).
     *
     * > **Note**
     * >
     * > Duplicate entries are allowed since one instrument can use the same sample multiple times.
     */
    public linkedTo: BasicInstrument[] = [];
    /**
     * The data as the file stores it. Undefined for new audio data.
     */
    protected rawData?: SampleRawData;
    /**
     * The new audio data, or the decoded raw data.
     */
    protected audioData?: Float32Array;
    /**
     * The length in sample points.
     */
    protected length = 0;
    /**
     * If the sample plays as silence, because its raw data failed to decode or it has no data.
     * The failure is logged once and isn't tried again until the sample gets new data.
     */
    protected decodeFailed = false;

    /**
     * Creates a new `BasicSample`.
     *
     * > **Tip**
     * >
     * > For an easier to use constructor, consider using {@link EmptySample} instead.
     *
     * @param sampleName The sample's name.
     * @param sampleRate The sample's rate in Hz.
     * @param originalKey The sample's pitch as a MIDI note number.
     * @param pitchCorrection The sample's pitch correction in cents.
     * @param sampleType The sample's type, one of the {@link SampleTypes}.
     * @param loopStart The sample's loop start relative to the sample start in sample points.
     * @param loopEnd The sample's loop end relative to the sample start in sample points. Exclusive.
     */
    public constructor(
        sampleName: string,
        sampleRate: number,
        originalKey: number,
        pitchCorrection: number,
        sampleType: SampleType,
        loopStart: number,
        loopEnd: number
    ) {
        this.name = sampleName;
        this.sampleRate = sampleRate;
        this.originalKey = originalKey;
        this.pitchCorrection = pitchCorrection;
        this.loopStart = loopStart;
        this.loopEnd = loopEnd;
        this.sampleType = sampleType;
    }

    /**
     * Indicates if the sample holds any data.
     * A sample loaded with `sampleData: false` or released with {@link BasicSample.releaseData} does not.
     */
    public get hasData() {
        return this.audioData !== undefined || this.rawData !== undefined;
    }

    /**
     * The sample's length in sample points. Samples without data keep the length they had.
     *
     * It is set together with the data, see {@link BasicSample.setRawData} and {@link BasicSample.setAudioData}.
     */
    public get sampleLength() {
        return this.length;
    }

    /**
     * If the sample is linked to another sample.
     */
    public get isLinked(): boolean {
        return (
            this.sampleType === SampleTypes.rightSample ||
            this.sampleType === SampleTypes.leftSample ||
            this.sampleType === SampleTypes.linkedSample
        );
    }

    /**
     * How many instruments is this sample used by.
     */
    public get useCount() {
        return this.linkedTo.length;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * If the decoded float data is currently held in memory.
     * Check it before {@link getAudioData} to know if the call has to decode,
     * then use {@link releaseDecoded} to drop the copy again.
     */
    public get isDecoded() {
        return this.audioData !== undefined;
    }

    /**
     * Gets the data as the file stores it, without decoding or copying it.
     * Don't change the returned array, since core reads what a file holds only once.
     * Give {@link setRawData} a new array instead.
     * @returns The raw data, or undefined if the sample has new audio data or no data at all.
     */
    public getRawData() {
        return this.rawData;
    }

    /**
     * Replaces the sample's data with 16-bit sample points, which SoundFont 2 files store unchanged.
     * The sample becomes as long as the points. The sample rate and loop points are not changed.
     * @param points The sample points.
     */
    public setRawData(points: Int16Array): void;
    /**
     * Replaces the sample's data with a whole file, which is written back unchanged to files that allow it.
     * The sample rate and loop points are not changed.
     *
     * > **Tip**
     * >
     * > To save new audio in a given format, such as 24-bit, pass a WAV file:
     * >
     * > ```ts
     * > const wav = AudioFiles.writeWAV([audioData], sampleRate, { format: "s24le", normalizeAudio: false });
     * > sample.setRawData(new Uint8Array(wav), audioData.length);
     * > sample.sampleRate = sampleRate;
     * > ```
     * >
     * > To compress a sample, pass the encoded audio. If the encoder resamples, set the new length, rate and loop points:
     * >
     * > ```ts
     * > sample.setRawData(await encodeVorbis(sample.getAudioData(), sample.sampleRate), sample.sampleLength);
     * > ```
     *
     * > **Warning**
     * >
     * > For an SFe file, data that wasn't read from a file has to be a WAV file in a format that SFe 4.0 (section 6.3)
     * > lists, or an Ogg Vorbis or FLAC stream. `writeSFe` writes the data as it is and doesn't check this.
     *
     * @param file The file, see {@link SampleRawData}. Core reads what it holds only once,
     * so it must not change after this. Give new data in a new array.
     * @param sampleLength The length in sample points. It is used as given: audio beyond it is cut when decoding,
     * and missing points become 0. SFe 4.0 (section 6.3) doesn't allow a length longer than the stream holds.
     */
    public setRawData(file: Uint8Array, sampleLength: number): void;
    public setRawData(rawData: SampleRawData, sampleLength = 0) {
        this.rawData = rawData;
        this.audioData = undefined;
        // 16-bit points are not a file, so the sample is exactly as long as they are.
        // A length passed with them from JavaScript is ignored
        this.length =
            rawData instanceof Int16Array ? rawData.length : sampleLength;
        this.decodeFailed = false;
    }

    /**
     * Drops all the sample's data. The parameters and {@link BasicSample.sampleLength} stay.
     * Until the sample gets new data, reading its audio data throws an error, and it plays and is written as silence.
     */
    public releaseData() {
        this.audioData = undefined;
        this.rawData = undefined;
        this.decodeFailed = false;
    }

    /**
     * Drops the decoded float data if the sample can decode it again from its raw data.
     * New audio data (set with {@link BasicSample.setAudioData}) is kept.
     * @returns True if the decoded data was dropped.
     */
    public releaseDecoded() {
        if (this.audioData && this.rawData) {
            this.audioData = undefined;
            return true;
        }
        return false;
    }

    /**
     * Resamples the audio data _in-place_ to a given sample rate.
     * A sample with a rate of 0 is left as it is, and so is one that plays as silence
     * because its data can't be decoded or it has none.
     * @param newSampleRate The new sample rate, in hertz.
     * @throws Error if the new sample rate is not above 0.
     */
    public resampleData(newSampleRate: number) {
        if (!(newSampleRate > 0)) {
            throw new Error(
                `Invalid sample rate: ${newSampleRate}. It must be above 0.`
            );
        }
        // There is no rate to convert from
        if (this.sampleRate === 0) return;
        const audioData = this.getPlayableAudio();
        // A sample that plays as silence is kept as it is
        if (!audioData) return;
        const ratio = newSampleRate / this.sampleRate;
        const resampled = new Float32Array(
            // A very short sample keeps one point
            Math.max(
                Math.min(1, audioData.length),
                Math.floor(audioData.length * ratio)
            )
        );
        for (let i = 0; i < resampled.length; i++) {
            resampled[i] = audioData[Math.floor(i * (1 / ratio))];
        }
        // Adjust loop points
        this.loopStart = Math.floor(this.loopStart * ratio);
        this.loopEnd = Math.floor(this.loopEnd * ratio);
        // Mark the data as overridden so the resampled data is written
        this.setAudioData(resampled, newSampleRate);
    }

    /**
     * Sets the sample type and unlinks if needed.
     * @param type The type to set it to.
     */
    public setSampleType(type: SampleType) {
        // Validate before changing anything
        if ((type & 0x80_00) > 0) {
            throw new Error("ROM samples are not supported.");
        }
        this.sampleType = type;
        if (this.isLinked) {
            return;
        }

        // Unlink the other sample
        if (this.linkedSample) {
            this.linkedSample.linkedSample = undefined;
            this.linkedSample.sampleType = type;
        }

        this.linkedSample = undefined;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Unlinks the sample from its stereo link if it has any.
     */
    public unlinkSample() {
        this.setSampleType(SampleTypes.monoSample);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Links a stereo sample.
     * @param sample The sample to link to.
     * @param type Either left, right or linked. The linked sample will be set appropriately as well.
     */
    public setLinkedSample(sample: BasicSample, type: SampleType) {
        // Sanity check
        if (sample.linkedSample) {
            throw new Error(
                `${sample.name} is linked to ${sample.linkedSample.name}. Unlink it first.`
            );
        }
        // Testcase: pc98_ym2608.sf2
        if (this === sample)
            throw new Error(`${sample.name} cannot be linked to itself.`);
        // Validate before linking so an error does not leave the samples half-linked
        if (
            type !== SampleTypes.leftSample &&
            type !== SampleTypes.rightSample &&
            type !== SampleTypes.linkedSample
        )
            throw new Error("Invalid sample type: " + type);

        this.linkedSample = sample;
        sample.linkedSample = this;
        switch (type) {
            case SampleTypes.leftSample: {
                this.setSampleType(SampleTypes.leftSample);
                sample.setSampleType(SampleTypes.rightSample);

                break;
            }
            case SampleTypes.rightSample: {
                this.setSampleType(SampleTypes.rightSample);
                sample.setSampleType(SampleTypes.leftSample);

                break;
            }
            case SampleTypes.linkedSample: {
                this.setSampleType(SampleTypes.linkedSample);
                sample.setSampleType(SampleTypes.linkedSample);

                break;
            }
            // Other types were rejected above
        }
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Links the sample to a given instrument.
     * @param instrument the instrument to link to.
     * @internal
     */
    public linkTo(instrument: BasicInstrument) {
        this.linkedTo.push(instrument);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Unlinks the sample from a given instrument.
     * @param instrument the instrument to unlink from.
     * @internal
     */
    public unlinkFrom(instrument: BasicInstrument) {
        const index = this.linkedTo.indexOf(instrument);
        if (index === -1) {
            SpessaLog.warn(
                `Cannot unlink ${instrument.name} from ${this.name}: not linked.`
            );
            return;
        }
        this.linkedTo.splice(index, 1);
    }

    /**
     * Gets the audio data of this sample, decoding the raw data if needed.
     *
     * > **Important**
     * >
     * > The returned array is the sample's own data, not a copy, and clones of the sample share it.
     * > Copy it before changing it or before passing it to code that may transfer it to a worker.
     *
     * @returns The audio data as 32-bit floats, exactly {@link sampleLength} points long.
     * @throws Error if the sample has no data, or if its data can't be decoded (SFe 4.0, section 6.3), even with a length of 0.
     * The failure is remembered until the sample gets new data. Compressed data can't be decoded
     * before {@link BasicSoundBank.ready} resolves.
     */
    public getAudioData(): Float32Array {
        if (!this.hasData) throw new Error(noDataError(this.name));
        const audioData = this.getPlayableAudio();
        if (!audioData) throw new Error(decodingError(this.name));
        return audioData;
    }

    /**
     * Gets the audio data for playing or writing the sample, decoding the raw data if needed.
     * @returns The audio data, or undefined if the sample plays as silence, because its data can't be decoded
     * or it has none. The reason is logged once.
     * @internal
     */
    public getPlayableAudio() {
        if (this.audioData || this.decodeFailed) return this.audioData;
        if (this.rawData) {
            try {
                this.audioData = decodeRawData(this.rawData, this.length);
                return this.audioData;
            } catch (error) {
                SpessaLog.warn(
                    `${decodingError(this.name)} Reason: ${(error as Error).message}`
                );
            }
        } else {
            SpessaLog.warn(`${noDataError(this.name)} It plays as silence.`);
        }
        // Decoding before BasicSoundBank.ready fails and is remembered like any other failure.
        // Awaiting it is the caller's job
        this.decodeFailed = true;
        return undefined;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Replaces the sample's data with new audio. SFe files store it as 32-bit floats, others as 16-bit.
     * @param audioData The new audio data.
     * @param sampleRate The new sample rate, in Hertz.
     */
    public setAudioData(audioData: Float32Array, sampleRate: number) {
        this.rawData = undefined;
        this.audioData = audioData;
        this.length = audioData.length;
        this.sampleRate = sampleRate;
        this.decodeFailed = false;
    }
}

/**
 * A simplified class for creating {@link BasicSample}.
 *
 * @group Sound Banks.Samples
 */
export class EmptySample extends BasicSample {
    public constructor() {
        super("", 44_100, 60, 0, SampleTypes.monoSample, 0, 0);
    }
}
