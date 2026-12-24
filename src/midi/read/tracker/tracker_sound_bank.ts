import { BasicSoundBank } from "../../../soundbank/basic_soundbank/basic_soundbank";
import { encodePCM } from "../../../utils/audio_files/pcm";
import { EmptySample } from "../../../soundbank/basic_soundbank/basic_sample";
import { BasicInstrument } from "../../../soundbank/basic_soundbank/basic_instrument";
import { BasicPreset } from "../../../soundbank/basic_soundbank/basic_preset";
import { Generator } from "../../../soundbank/basic_soundbank/generator";
import {
    type GeneratorType,
    GeneratorTypes
} from "../../../soundbank/basic_soundbank/generator_types";
import { Modulator } from "../../../soundbank/basic_soundbank/modulator";
import { ModulatorSource } from "../../../soundbank/basic_soundbank/modulator_source";
import { ModulatorCurveTypes } from "../../../soundbank/enums";
import { type MIDIController, MIDIControllers } from "../../enums";
import {
    FILTER_CUTOFF_CC,
    FILTER_CUTOFF_FINE_CC,
    FILTER_CUTOFF_RANGE,
    FILTER_RESONANCE_CC,
    FILTER_RESONANCE_FINE_CC,
    FILTER_RESONANCE_RANGE,
    OFFSET_COARSE_CC,
    OFFSET_FINE_CC,
    OFFSET_FINEST_CC
} from "./tracker_midi_track";
import {
    type TrackerLoopType,
    TrackerLoopTypes,
    type TrackerSample,
    type TrackerSampleVariant,
    TrackerSampleVariants
} from "./types";

const modulator = (
    cc: MIDIController,
    destination: GeneratorType,
    amount: number,
    isBipolar = false
) =>
    new Modulator(
        new ModulatorSource(cc, ModulatorCurveTypes.linear, true, isBipolar),
        new ModulatorSource(),
        destination,
        amount,
        0
    );
// The modulators of a 14-bit value, where the low bits are worth 1/128 of the high ones.
// The amounts are multiples of 128, so the smaller one is whole as the file stores it
const modulators14 = (
    cc: MIDIController,
    fine: MIDIController,
    destination: GeneratorType,
    amount: number
) => [
    modulator(cc, destination, amount),
    modulator(fine, destination, amount / 128)
];

/**
 * The volume envelope release (in timecents) of the sound bank instruments.
 * Short, as trackers cut the notes instantly.
 */
const RELEASE_TIMECENTS = -9000;

/**
 * How one variant of a tracker sample is laid out in the sound bank.
 * The synthesizer plays it forwards from the start offset and loops it forwards,
 * so ping-pong loops are unrolled and reversed playback uses reversed data.
 */
interface SampleLayout {
    sampleIndex: number;
    variant: TrackerSampleVariant;
    /**
     * The loop of the source data this layout plays (before reversing and unrolling).
     */
    loopType: TrackerLoopType;
    loopStart: number;
    loopEnd: number;
    /**
     * The length of the source sample.
     */
    sourceLength: number;
    /**
     * The length of the sound bank sample.
     */
    length: number;
    /**
     * The sound bank loop, both zero if the sample does not loop.
     */
    playLoopStart: number;
    playLoopEnd: number;
}

/**
 * Unrolls or trims the data of a sample for a forward-looping synthesizer.
 * @param data The source data (already reversed for reversed playback).
 * @param loopType The loop type.
 * @param loopStart The loop start.
 * @param loopEnd The loop end.
 * @param pingPongTail How far before the loop end the backward part starts, see {@link TrackerSampleBank}.
 */
function layoutData(
    data: Float32Array,
    loopType: TrackerLoopType,
    loopStart: number,
    loopEnd: number,
    pingPongTail: number
) {
    if (loopType !== TrackerLoopTypes.pingPong) {
        return data;
    }
    // Unroll the ping-pong loop into a forward loop
    const forward = data.subarray(0, loopEnd);
    const backward = data.slice(loopStart + 1, loopEnd + 1 - pingPongTail);
    backward.reverse();
    const out = new Float32Array(forward.length + backward.length);
    out.set(forward);
    out.set(backward, forward.length);
    return out;
}

/**
 * Creates the sound bank of a tracker module.
 * Every sample is one preset, selected with its index (program, and bank MSB above 127).
 * Extra variants of a sample (the sample after the sustain loop is released, reversed playback)
 * get their own presets after the samples, created when the playback first needs them.
 */
export class TrackerSampleBank {
    private readonly samples: TrackerSample[];
    private readonly layouts = new Array<SampleLayout | undefined>();
    private readonly variantPresets = new Map<number, number>();
    /**
     * The backward part of an unrolled ping-pong loop starts this many points before the loop end.
     * 2 plays every point once per direction, 1 repeats the last point (Impulse Tracker).
     */
    private readonly pingPongTail: number;

    /**
     * Creates the sound bank of the samples.
     * @param samples The module samples.
     * @param repeatPingPongEnd If ping-pong loops play their last point twice, like Impulse Tracker.
     */
    public constructor(samples: TrackerSample[], repeatPingPongEnd = false) {
        this.samples = samples;
        this.pingPongTail = repeatPingPongEnd ? 1 : 2;
        for (const [index, sample] of samples.entries()) {
            this.layouts.push(
                sample.data.length > 0
                    ? this.createLayout(index, TrackerSampleVariants.normal)
                    : undefined
            );
        }
    }

    /**
     * Gets the preset of a sample variant, creating it if needed.
     * @param sampleIndex The index of the sample in the module.
     * @param variant The variant.
     * @returns The preset index.
     */
    public getPreset(sampleIndex: number, variant: TrackerSampleVariant) {
        if (variant === TrackerSampleVariants.normal) {
            return sampleIndex;
        }
        const key = sampleIndex * 4 + variant;
        let preset = this.variantPresets.get(key);
        if (preset === undefined) {
            preset = this.layouts.length;
            this.layouts.push(this.createLayout(sampleIndex, variant));
            this.variantPresets.set(key, preset);
        }
        return preset;
    }

    /**
     * Gets the length of a preset's sample.
     * @param preset The preset index.
     */
    public getLength(preset: number) {
        return this.layouts[preset]?.length ?? 0;
    }

    /**
     * Gets the loop start of a preset's sample.
     * @param preset The preset index.
     */
    public getLoopStart(preset: number) {
        return this.layouts[preset]?.playLoopStart ?? 0;
    }

    /**
     * Checks if a preset's sample loops.
     * @param preset The preset index.
     */
    public isLooped(preset: number) {
        const layout = this.layouts[preset];
        return !!layout && layout.playLoopEnd > layout.playLoopStart;
    }

    /**
     * Advances a playback position, wrapping it in the loop.
     * @param preset The preset index.
     * @param position The position in the preset's sample.
     * @param frames The amount of sample points to advance.
     * @returns The new position, Infinity if the sample has ended.
     */
    public advance(preset: number, position: number, frames: number) {
        const layout = this.layouts[preset];
        if (!layout) {
            return Infinity;
        }
        position += frames;
        if (layout.playLoopEnd > layout.playLoopStart) {
            if (position >= layout.playLoopEnd) {
                const length = layout.playLoopEnd - layout.playLoopStart;
                position =
                    layout.playLoopStart +
                    ((position - layout.playLoopStart) % length);
            }
            return position;
        }
        return position >= layout.length ? Infinity : position;
    }

    /**
     * Converts a position in a preset's sample to the position in the source sample.
     * @param preset The preset index.
     * @param position The position in the preset's sample.
     * @returns The source position and if it is played backwards.
     */
    public toSource(preset: number, position: number) {
        const layout = this.layouts[preset];
        if (!layout) {
            return { position: 0, backwards: false };
        }
        let backwards = false;
        if (
            layout.loopType === TrackerLoopTypes.pingPong &&
            position >= layout.loopEnd
        ) {
            backwards = true;
            position =
                layout.loopEnd -
                this.pingPongTail -
                (position - layout.loopEnd);
        }
        if (layout.variant === TrackerSampleVariants.reverse) {
            position = layout.sourceLength - 1 - position;
            backwards = !backwards;
        }
        return { position: Math.max(0, position), backwards };
    }

    /**
     * Converts a position in the source sample to the position in a preset's sample.
     * @param preset The preset index.
     * @param position The position in the source sample.
     * @param backwards If the source sample is played backwards.
     * @returns The position in the preset's sample.
     */
    public fromSource(preset: number, position: number, backwards: boolean) {
        const layout = this.layouts[preset];
        if (!layout) {
            return 0;
        }
        if (layout.variant === TrackerSampleVariants.reverse) {
            position = layout.sourceLength - 1 - position;
            backwards = !backwards;
        }
        if (
            backwards &&
            layout.loopType === TrackerLoopTypes.pingPong &&
            position > layout.loopStart &&
            position <= layout.loopEnd - this.pingPongTail
        ) {
            position =
                layout.loopEnd +
                (layout.loopEnd - this.pingPongTail - position);
        }
        return this.advance(preset, Math.max(0, position), 0);
    }

    /**
     * Writes the sound bank.
     * @param title The module title.
     * @param formatName The module format name.
     * @param rootKey The MIDI key at which the samples play at their middle C rate.
     * @param attenuation The attenuation of every sample in centibels.
     * @returns The SFe binary. SF2 can't store the gain modulators of the resonance.
     */
    public write(
        title: string,
        formatName: string,
        rootKey: number,
        attenuation: number
    ) {
        const bank = new BasicSoundBank("sfe");
        bank.soundBankInfo.name = title || "Tracker module";
        bank.soundBankInfo.software = "SpessaSynth";
        bank.soundBankInfo.comment = `Converted from ${formatName}`;

        const modulators = [
            // The sample offset controllers modulate the sample start.
            // The largest amount, each step is 255.99 sample points.
            // The synthesizer truncates the result, so offsets land one sample point early
            modulator(OFFSET_FINE_CC, GeneratorTypes.startAddrsOffset, 32_767),
            // 2 sample points per step
            modulator(OFFSET_FINEST_CC, GeneratorTypes.startAddrsOffset, 256),
            modulator(
                OFFSET_COARSE_CC,
                GeneratorTypes.startAddrsCoarseOffset,
                128
            ),
            // The resonant filter, zero leaves it open
            ...modulators14(
                FILTER_CUTOFF_CC,
                FILTER_CUTOFF_FINE_CC,
                GeneratorTypes.initialFilterFc,
                -FILTER_CUTOFF_RANGE
            ),
            ...modulators14(
                FILTER_RESONANCE_CC,
                FILTER_RESONANCE_FINE_CC,
                GeneratorTypes.initialFilterQ,
                FILTER_RESONANCE_RANGE
            ),
            // The synthesizer lowers the gain by half of the resonance, trackers do not.
            // The gain generator is SFe only, a negative attenuation would stop at 0
            ...modulators14(
                FILTER_RESONANCE_CC,
                FILTER_RESONANCE_FINE_CC,
                GeneratorTypes.gain,
                FILTER_RESONANCE_RANGE / 2
            ),
            // Replaces the default one, which ends just before the right side at 127.
            // This one is completely left at 1 and completely right at 127
            modulator(MIDIControllers.pan, GeneratorTypes.pan, 508, true)
        ];

        for (const [preset, layout] of this.layouts.entries()) {
            if (!layout) {
                continue;
            }
            const trackerSample = this.samples[layout.sampleIndex];
            const baseName =
                trackerSample.name.trim() || `Sample ${layout.sampleIndex + 1}`;
            const name =
                layout.variant === TrackerSampleVariants.release
                    ? `${baseName} (release)`
                    : layout.variant === TrackerSampleVariants.reverse
                      ? `${baseName} (reverse)`
                      : baseName;
            const channels = trackerSample.rightData
                ? [trackerSample.data, trackerSample.rightData]
                : [trackerSample.data];

            const instrument = new BasicInstrument();
            instrument.name = name;
            instrument.globalZone.addGenerators(
                new Generator(GeneratorTypes.releaseVolEnv, RELEASE_TIMECENTS),
                new Generator(GeneratorTypes.initialAttenuation, attenuation),
                new Generator(
                    GeneratorTypes.sampleModes,
                    layout.playLoopEnd > layout.playLoopStart ? 1 : 0
                )
            );
            instrument.globalZone.addModulators(
                ...modulators.map((m) => Modulator.copyFrom(m))
            );
            for (const [c, source] of channels.entries()) {
                let data = source;
                if (layout.variant === TrackerSampleVariants.reverse) {
                    data = source.slice();
                    data.reverse();
                }
                const sample = new EmptySample();
                sample.name =
                    channels.length > 1 ? `${name} ${c ? "R" : "L"}` : name;
                sample.originalKey = rootKey;
                sample.sampleRate = Math.round(trackerSample.middleCRate);
                // Trackers have 8-bit and 16-bit samples, so floats would only make the bank larger
                const points = encodePCM(
                    [
                        layoutData(
                            data,
                            layout.loopType,
                            layout.loopStart,
                            layout.loopEnd,
                            this.pingPongTail
                        )
                    ],
                    "s16le"
                );
                sample.setRawData(
                    new Int16Array(
                        points.buffer,
                        points.byteOffset,
                        points.byteLength / 2
                    )
                );
                sample.loopStart = layout.playLoopStart;
                sample.loopEnd = layout.playLoopEnd;
                bank.addSamples([sample]);
                const zone = instrument.createZone(sample);
                if (channels.length > 1) {
                    // Stereo samples play both channels panned hard left and right.
                    // Trackers play each channel at the level of a centered mono sample, 3 dB lower.
                    zone.addGenerators(
                        new Generator(GeneratorTypes.pan, c ? 500 : -500),
                        new Generator(
                            GeneratorTypes.initialAttenuation,
                            attenuation + 30
                        )
                    );
                }
            }
            bank.addInstruments([instrument]);

            const bankPreset = new BasicPreset(bank);
            bankPreset.name = name;
            bankPreset.program = preset & 0x7f;
            bankPreset.bankMSB = preset >> 7;
            bankPreset.createZone(instrument);
            bank.addPresets([bankPreset]);
        }
        bank.flush();
        return bank.writeSFe();
    }

    private createLayout(
        sampleIndex: number,
        variant: TrackerSampleVariant
    ): SampleLayout {
        const sample = this.samples[sampleIndex];
        const length = sample.data.length;
        // The sustain loop plays while the key is held, so it is the default one
        const sustain =
            variant !== TrackerSampleVariants.release &&
            (sample.sustainLoopType ?? TrackerLoopTypes.none) !==
                TrackerLoopTypes.none;
        let loopType = sustain
            ? (sample.sustainLoopType ?? TrackerLoopTypes.none)
            : sample.loopType;
        let loopStart = sustain
            ? (sample.sustainLoopStart ?? 0)
            : sample.loopStart;
        let loopEnd = sustain ? (sample.sustainLoopEnd ?? 0) : sample.loopEnd;
        loopEnd = Math.min(loopEnd, length);
        if (loopStart >= loopEnd) {
            loopType = TrackerLoopTypes.none;
        }
        if (variant === TrackerSampleVariants.reverse) {
            // The loop region mirrored into the reversed data
            [loopStart, loopEnd] = [length - loopEnd, length - loopStart];
        }
        if (loopType === TrackerLoopTypes.none) {
            loopStart = 0;
            loopEnd = 0;
        }
        let playLength = length;
        const playLoopStart = loopStart;
        let playLoopEnd = loopEnd;
        if (loopType === TrackerLoopTypes.pingPong) {
            playLength =
                loopEnd + Math.max(0, loopEnd - loopStart - this.pingPongTail);
            playLoopEnd = playLength;
        }
        return {
            sampleIndex,
            variant,
            loopType,
            loopStart,
            loopEnd,
            sourceLength: length,
            length: playLength,
            playLoopStart,
            playLoopEnd
        };
    }
}
