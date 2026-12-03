import type { DelayMemory } from "../../../dsp/delay_memory";
import { type XGBlock, XGBlocks, type XGMixLaw, XGMixLaws } from "./enums";
import { dryGain, wetGain } from "./levels";

/**
 * The number of effect parameters (1-16 in the specification, 0-15 here).
 */
const PARAMETER_COUNT = 16;

/**
 * Dry/Wet, parameter 10 of every type that has one.
 */
const DRY_WET = 9;

/**
 * The range of a parameter without its own entry in `ranges`.
 */
const FULL_RANGE = [0, 127] as const;

/**
 * The base of every XG effect type.
 *
 * It keeps the 16 parameters, clamped to the ranges the MU2000 accepts, and the connection. A type owns its blocks,
 * turns the parameters into block settings in `update` (called after every change and on a connection change) and
 * runs the blocks in `render` at the host's rate. Before `update` the base sets `dry` and `wet` from Dry/Wet
 * (parameter 10) by the type's `mixLaw`.
 *
 * Levels are relative to a unity THRU: in the insertion connection the output is dry plus wet with a THRU equal to
 * the input, in the system connection it is the wet signal as the MU2000 returns it compared to a THRU in the same
 * block. The block applies its return, pan and sends on top.
 * @internal
 */
export abstract class XGEffect {
    protected readonly sampleRate;
    /**
     * True in the variation and insertion blocks, which can run the type in the insertion connection.
     */
    protected readonly variation;
    /**
     * The current raw parameter values (0-15, parameter 1 is 0): 7-bit, or 14-bit for the two byte parameters.
     */
    protected readonly parameters = new Int16Array(PARAMETER_COUNT);
    /**
     * The default parameters of this type: the values the MU2000 loads with it. The S-YXG50 loads the same for the
     * types it has, except a lower Density on HALL 1, ROOM 2, ROOM 3 and the shaped rooms and other Reverb Times on the
     * GM2 reverb types (HALL L, ROOM S, ROOM M, ROOM L, GM PLATE).
     */
    protected abstract readonly defaults: readonly number[];
    /**
     * The lowest and highest value of each parameter that does not span 0-127. Like the MU2000, a value outside is
     * clamped. The keys count from 0 (key 0 is parameter 1), where the type docs count from 1.
     */
    protected readonly ranges: Readonly<
        Record<number, readonly [number, number]>
    > = {};
    /**
     * The law of Dry/Wet (parameter 10). Without one the type puts out the effect alone.
     */
    protected readonly mixLaw: XGMixLaw = XGMixLaws.none;
    /**
     * The gains of the dry and the wet signal: Dry/Wet by `mixLaw` in the insertion connection, the wet signal alone
     * in the system connection. Set before every `update`.
     */
    protected dry = 0;
    protected wet = 1;
    /**
     * The connection of the last `process` call: dry plus wet (true) or the wet signal only.
     */
    private insertionConnection = false;

    /**
     * @param sampleRate The host rate, in Hertz.
     * @param memory The block's shared delay memory, for the types with delay lines.
     * @param block The block the type runs in.
     */
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        this.sampleRate = sampleRate;
        this.variation =
            block === XGBlocks.variation || block === XGBlocks.insertion;
        // This type's lines start where every other type's do
        memory.rewind();
    }

    /**
     * Loads the defaults and clears the audio state.
     */
    public reset() {
        this.parameters.set(this.defaults);
        this.clear();
        this.apply();
    }

    /**
     * @param parameter The parameter (0-15).
     * @param value The raw value: 7-bit, or 14-bit for the two byte parameters.
     * @returns Whether the value changed.
     */
    public setParameter(parameter: number, value: number) {
        if (parameter < 0 || parameter >= PARAMETER_COUNT) return false;
        const [low, high] = this.ranges[parameter] ?? FULL_RANGE;
        const clamped = Math.max(low, Math.min(high, value));
        if (clamped === this.parameters[parameter]) return false;
        this.parameters[parameter] = clamped;
        this.apply();
        return true;
    }

    /**
     * @returns A copy of the 16 clamped raw parameter values.
     */
    public getSnapshot() {
        return this.parameters.slice();
    }

    /**
     * Processes the effect and **overwrites** the outputs.
     * @param inputLeft The left input.
     * @param inputRight The right input.
     * @param outputLeft The left output.
     * @param outputRight The right output.
     * @param sampleCount The number of samples.
     * @param insertionConnection The insertion connection (dry plus wet) instead of the system connection (wet only).
     */
    public process(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number,
        insertionConnection: boolean
    ) {
        if (insertionConnection !== this.insertionConnection) {
            this.insertionConnection = insertionConnection;
            this.apply();
        }
        this.render(
            inputLeft,
            inputRight,
            outputLeft,
            outputRight,
            sampleCount
        );
    }

    /**
     * Runs the blocks, overwriting the outputs.
     * @param inputLeft The left input.
     * @param inputRight The right input.
     * @param outputLeft The left output.
     * @param outputRight The right output.
     * @param sampleCount The number of samples.
     */
    protected abstract render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ): void;

    /**
     * Clears the audio state (filter states, delay lines, LFO phases).
     */
    public abstract clear(): void;

    /**
     * Applies the parameters and the connection to the blocks.
     */
    protected abstract update(): void;

    /**
     * Sets the Dry/Wet gains, then the type's blocks.
     */
    private apply() {
        const value = this.parameters[DRY_WET];
        const insertion = this.insertionConnection;
        this.dry = insertion ? dryGain(this.mixLaw, value) : 0;
        this.wet = insertion ? wetGain(this.mixLaw, value) : 1;
        this.update();
    }
}

/**
 * Creates an XG type. All types of one block share the memory.
 * @internal
 */
export type XGEffectConstructor = new (
    sampleRate: number,
    memory: DelayMemory,
    block: XGBlock
) => XGEffect;
