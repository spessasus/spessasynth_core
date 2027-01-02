import type { VoiceParameters } from "../../../soundbank/types";
import type { BasicSample } from "../../../soundbank/basic_soundbank/basic_sample";
import {
    GeneratorTypes,
    PRE_VOICE_GENERATORS
} from "../../../soundbank/basic_soundbank/generator_types";
import { Modulator } from "../../../soundbank/basic_soundbank/modulator";

/**
 * Generators whose modulators are ignored (SFe 4.0, section 7.1).
 * The first ones act before the voice exists. The rest are not value generators, so SF2 does not allow modulators for
 * them (section 8.1.1). The sample offsets are not value generators either, but existing banks modulate them.
 */
const UNMODULATED_GENERATORS = new Set<number>([
    ...PRE_VOICE_GENERATORS,
    GeneratorTypes.overridingRootKey,
    GeneratorTypes.exclusiveClass,
    GeneratorTypes.sampleModes
]);

/**
 * Represents a cached voice
 */
export class CachedVoice {
    /**
     * Sample data of this voice. Undefined if the sample is played as silence, which starts no voice.
     */
    public readonly sampleData?: Float32Array;

    /**
     * The sample the data comes from.
     */
    public readonly sample: BasicSample;

    /**
     * The unmodulated (copied to) generators of the voice.
     */
    public readonly generators: Int16Array;

    /**
     * The voice's modulators.
     */
    public readonly modulators: Modulator[];

    /**
     * Exclusive class number for hi-hats etc.
     */
    public readonly exclusiveClass;

    /**
     * Target key of the voice (can be overridden by generators)
     */
    public readonly targetKey;

    /**
     * Target velocity of the voice (can be overridden by generators)
     */
    public readonly velocity;

    /**
     * MIDI root key of the sample
     */
    public readonly rootKey;
    /**
     * Start position of the loop
     */
    public readonly loopStart;
    /**
     * End position of the loop
     */
    public readonly loopEnd;

    /**
     * Playback step (rate) for sample pitch correction
     */
    public readonly playbackStep: number;

    public constructor(
        voiceParams: VoiceParameters,
        midiNote: number,
        velocity: number,
        sampleRate: number
    ) {
        const sample = voiceParams.sample;
        const generators = voiceParams.generators;
        // Modulators on the generators that are not plain values are ignored (SFe 4.0, section 7.1)
        this.modulators = voiceParams.modulators
            .filter((m) => !UNMODULATED_GENERATORS.has(m.destination))
            .map(
                (m) =>
                    new Modulator(
                        m.primarySource,
                        m.secondarySource,
                        m.destination,
                        m.transformAmount,
                        m.transformType
                    )
            );
        this.generators = generators;

        // Root key override
        this.rootKey = sample.originalKey;
        if (generators[GeneratorTypes.overridingRootKey] > -1) {
            this.rootKey = generators[GeneratorTypes.overridingRootKey];
        }

        // Key override
        this.targetKey = midiNote;
        if (generators[GeneratorTypes.keyNum] > -1) {
            this.targetKey = generators[GeneratorTypes.keyNum];
        }

        // Velocity override
        // Note: use a separate velocity to not override the cached velocity
        // Testcase: LiveHQ Natural SoundFont GM - the Glockenspiel preset
        this.velocity = velocity;
        if (generators[GeneratorTypes.velocity] > -1) {
            this.velocity = generators[GeneratorTypes.velocity];
        }
        this.exclusiveClass = generators[GeneratorTypes.exclusiveClass];

        // Create the sample for the wavetable oscillator
        // Offsets are calculated at note on time (to allow for modulation of them)
        this.loopStart = sample.loopStart;
        this.loopEnd = sample.loopEnd;
        // A sample with a rate of 0, with data that can't be decoded or without data is played as silence.
        // It starts no voice, but its zone still ends the other voices of its exclusive class in note on (SFe 4.0, section 6.3).
        // SFe leaves samples with less than 2 points to the synthesizer, and core treats them the same way
        if (sample.sampleRate > 0 && sample.sampleLength >= 2)
            this.sampleData = sample.getPlayableAudio();
        this.sample = sample;
        this.playbackStep =
            (sample.sampleRate / sampleRate) *
            Math.pow(2, sample.pitchCorrection / 1200); // Cent tuning
        // SampleModes is read at note on, after the modulators
    }
}
