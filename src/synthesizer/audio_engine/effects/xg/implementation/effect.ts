import { DelayMemory } from "../../dsp/delay_memory";
import { XG_EFFECT_TYPES } from "./dsp/effect_list";
import { XGBlocks } from "./dsp/enums";
import type { XGEffect } from "./dsp/xg_effect";
import type { XGEffectBlock } from "../interface/xg_effect_block";
import type { XGEffectBlockSnapshot } from "../../../../../midi/parameters/xg_effects";

/**
 * The default implementation for {@link XGEffectBlock}.
 *
 * This class represents a single XG effect block.
 * Each block contains a specific processor and may be an insertion or system effect.
 * This class does the mixing and routing of the effect.
 *
 * @group Synthesizer.XG Effects
 */
export abstract class DefaultXGEffect implements XGEffectBlock {
    /**
     * The output of the current type, filled by {@link run}.
     */
    protected readonly outputLeft;
    protected readonly outputRight;
    /**
     * The types of this block.
     * Effect type: processor.
     */
    private readonly effects = new Map<number, XGEffect>();
    /**
     * The type that runs if the selected one and its basic type (LSB 0) are missing.
     */
    private readonly fallback;
    private effect;
    private readonly defaultType;
    private type;
    /**
     * If a parameter was changed since the type was loaded.
     */
    private edited = false;

    /**
     * Initializes the new XG effect block.
     * @param block The kind of this block.
     * @param defaultType The default effect type.
     * @param fallbackType The type that runs in case the selected one is missing.
     * @param sampleRate The sample rate, in Hertz.
     * @param maxBufferSize The maximum buffer size the synthesizer can render at once.
     * Processing more samples than this is not supported and produces undefined output.
     * @hidden
     */
    protected constructor(
        block: "reverb" | "chorus" | "variation" | "insertion",
        defaultType: number,
        fallbackType: number,
        sampleRate: number,
        maxBufferSize: number
    ) {
        // Only one type runs at a time, so they all share one delay memory
        const memory = new DelayMemory();
        const types = XG_EFFECT_TYPES[block];
        for (const [type, Constructor] of types) {
            this.effects.set(
                type,
                new Constructor(sampleRate, memory, XGBlocks[block])
            );
        }
        this.fallback = this.effects.get(fallbackType)!;
        this.effect = this.effects.get(defaultType)!;
        this.defaultType = defaultType;
        this.type = defaultType;
        this.outputLeft = new Float32Array(maxBufferSize);
        this.outputRight = new Float32Array(maxBufferSize);
    }

    public setType(type: number) {
        // The MU2000 ignores a select of the type it already has, unless its parameters were edited
        if (type === this.type && !this.edited) return;
        this.load(type);
    }

    public getType() {
        return this.type;
    }

    public reset() {
        this.load(this.defaultType);
    }

    public setParameter(param: number, value: number) {
        // The MU2000 does not count writing the current value as an edit
        if (this.effect.setParameter(param, value)) this.edited = true;
    }

    public getSnapshot(): XGEffectBlockSnapshot {
        return {
            type: this.type,
            params: this.effect.getSnapshot()
        };
    }

    public applySnapshot(snapshot: XGEffectBlockSnapshot) {
        this.load(snapshot.type);
        const params = snapshot.params;
        for (let i = 0; i < 16 && i < params.length; i++) {
            this.setParameter(i, params[i]);
        }
    }

    /**
     * Clears what the current type was playing, its parameters stay.
     */
    protected clear() {
        this.effect.clear();
    }

    /**
     * Runs the current type into the output buffers of this block.
     * @param inputLeft The left input. It always starts at index 0.
     * @param inputRight The right input. It always starts at index 0.
     * @param sampleCount The amount of samples to process.
     * @param insertionConnection True if the output is the dry and the wet signal (the Dry/Wet parameter),
     * false if it is the wet signal only.
     */
    protected run(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        sampleCount: number,
        insertionConnection: boolean
    ) {
        this.effect.process(
            inputLeft,
            inputRight,
            this.outputLeft,
            this.outputRight,
            sampleCount,
            insertionConnection
        );
    }

    /**
     * Runs the current type in the insertion connection, replacing the input with its output.
     * @param inputLeft The left input. It always starts at index 0.
     * @param inputRight The right input. It always starts at index 0.
     * @param sampleCount The amount of samples to process.
     */
    protected insert(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        sampleCount: number
    ) {
        this.run(inputLeft, inputRight, sampleCount, true);
        // Copy without creating subarray views on the audio thread
        const { outputLeft, outputRight } = this;
        for (let i = 0; i < sampleCount; i++) {
            inputLeft[i] = outputLeft[i];
            inputRight[i] = outputRight[i];
        }
    }

    /**
     * Switches to a type with its defaults and an empty memory.
     * @param type The 16-bit type.
     */
    private load(type: number) {
        this.type = type;
        // Per the XG spec, a missing type uses its basic one (LSB 0)
        this.effect =
            this.effects.get(type) ??
            this.effects.get(type & 0xff_00) ??
            this.fallback;
        this.effect.reset();
        this.edited = false;
    }
}
