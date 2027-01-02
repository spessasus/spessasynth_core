import type { XGChorusBlock } from "../interface/xg_chorus_block";
import type { XGChorusBlockSnapshot } from "../../../../../midi/parameters/xg_effects";
import { DefaultXGSystemEffect } from "./system_effect";

/**
 * The first parameter (0-based) the MU2000's chorus block ignores. It takes parameters 1-9 and drops writes to 10-16
 * (Dry/Wet does not exist in the system connection), so a type there keeps its defaults for the input mode, the mid
 * band and the phase difference.
 */
const IGNORED_PARAMETERS = 9;

/**
 * The default implementation for {@link XGChorusBlock}.
 *
 * The default type is CHORUS 1. Unknown types use the type with LSB 0, or NO EFFECT (silence) if that is missing too.
 *
 * @group Synthesizer.XG Effects
 * @sealed
 */
export class DefaultXGChorus
    extends DefaultXGSystemEffect
    implements XGChorusBlock
{
    public sendToReverb = 0;

    /**
     * Constructs a new default XG chorus processor.
     * @param sampleRate The sample rate, in Hertz.
     * @param maxBufferSize The maximum buffer size the synthesizer can render at once.
     * Processing more samples than this is not supported and produces undefined output.
     */
    public constructor(sampleRate: number, maxBufferSize: number) {
        super("chorus", 0x41_00, 0x00_00, sampleRate, maxBufferSize);
    }

    /**
     * Resets this block to default values, including the processor type.
     */
    public reset() {
        super.reset();
        this.sendToReverb = 0;
    }

    public process(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        reverbLeft: Float32Array,
        reverbRight: Float32Array,
        startIndex: number,
        sampleCount: number
    ) {
        this.run(inputLeft, inputRight, sampleCount, false);
        this.mixSystemEffect(outputLeft, outputRight, startIndex, sampleCount);
        this.sendToBlock(
            reverbLeft,
            reverbRight,
            this.sendToReverb,
            sampleCount
        );
    }

    public setParameter(param: number, value: number) {
        if (param < IGNORED_PARAMETERS) super.setParameter(param, value);
    }

    /**
     * Gets a snapshot of this XG effect block.
     */
    public getSnapshot() {
        return {
            ...super.getSnapshot(),
            sendToReverb: this.sendToReverb
        };
    }

    /**
     * Restores this XG effect block from a snapshot.
     * @param snapshot The snapshot to restore.
     */
    public applySnapshot(snapshot: XGChorusBlockSnapshot) {
        super.applySnapshot(snapshot);
        this.sendToReverb = snapshot.sendToReverb;
    }
}
