import { DefaultXGEffect } from "./effect";
import type { XGSystemEffectBlock } from "../interface/xg_system_effect_block";
import type { XGSystemEffectBlockSnapshot } from "../../../../../midi/parameters/xg_effects";

const MIN_PAN = 1;
const MAX_PAN = 127;
const PAN_RESOLUTION = MAX_PAN - MIN_PAN;

// Initialize pan lookup tables
const panTableLeft = new Float32Array(PAN_RESOLUTION + 1);
const panTableRight = new Float32Array(PAN_RESOLUTION + 1);
for (let pan = MIN_PAN; pan <= MAX_PAN; pan++) {
    // Clamp to 0-1
    const realPan = (pan - MIN_PAN) / PAN_RESOLUTION;
    const tableIndex = pan - MIN_PAN;
    panTableLeft[tableIndex] = Math.cos((Math.PI / 2) * realPan);
    panTableRight[tableIndex] = Math.sin((Math.PI / 2) * realPan);
}

/**
 * The gain of the return at 64. The MU2000's parts reach the blocks 3.5 dB over their dry signal, which makes up for the
 * 3 dB the pan law takes at the center: a part sent at 127 through a THRU comes back as loud as its dry signal.
 */
const RETURN_GAIN = 1.5;

/**
 * The default implementation for {@link XGSystemEffectBlock}.
 *
 * System effects are global and have a send level for each channel, always adding wet output into them.
 *
 * @group Synthesizer.XG Effects
 */
export abstract class DefaultXGSystemEffect
    extends DefaultXGEffect
    implements XGSystemEffectBlock
{
    public return = 64;
    public pan = 64;

    /**
     * Resets this block to default values, including the processor type.
     */
    public reset() {
        super.reset();
        this.return = 64;
        this.pan = 64;
    }

    /**
     * Gets a snapshot of this XG effect block.
     */
    public getSnapshot(): XGSystemEffectBlockSnapshot {
        return {
            ...super.getSnapshot(),
            return: this.return,
            pan: this.pan
        };
    }

    /**
     * Restores this XG effect block from a snapshot.
     * @param snapshot The snapshot to restore.
     */
    public applySnapshot(snapshot: XGSystemEffectBlockSnapshot) {
        super.applySnapshot(snapshot);
        this.return = snapshot.return;
        this.pan = snapshot.pan;
    }

    /**
     * Mixes the staged wet output into the system effect destination, applying return and pan.
     * @param outputLeft The left output buffer.
     * @param outputRight The right output buffer.
     * @param startIndex The index to start mixing at into the output buffers.
     * @param sampleCount The amount of samples to mix.
     */
    protected mixSystemEffect(
        outputLeft: Float32Array,
        outputRight: Float32Array,
        startIndex: number,
        sampleCount: number
    ) {
        const gain = (RETURN_GAIN * this.return) / 64;
        const panIndex =
            Math.min(MAX_PAN, Math.max(MIN_PAN, this.pan)) - MIN_PAN;
        const gainLeft = panTableLeft[panIndex] * gain;
        const gainRight = panTableRight[panIndex] * gain;

        for (let i = 0; i < sampleCount; i++) {
            const outIndex = startIndex + i;
            outputLeft[outIndex] += this.outputLeft[i] * gainLeft;
            outputRight[outIndex] += this.outputRight[i] * gainRight;
        }
    }

    /**
     * Sends the wet output to another block. The MU2000 takes the send after the pan and before the return:
     * with the return at 0 the block it sends to still sounds, and with the pan hard left only its left side gets it.
     * @param inputLeft The left input buffer of the block.
     * @param inputRight The right input buffer of the block.
     * @param level The send level (0-127, 64 is 0 dB and 127 is +6 dB).
     * @param sampleCount The amount of samples to mix.
     */
    protected sendToBlock(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        level: number,
        sampleCount: number
    ) {
        // Common scenario
        if (level === 0) return;
        const gain = level / 64;
        const panIndex =
            Math.min(MAX_PAN, Math.max(MIN_PAN, this.pan)) - MIN_PAN;
        const gainLeft = panTableLeft[panIndex] * gain;
        const gainRight = panTableRight[panIndex] * gain;
        for (let i = 0; i < sampleCount; i++) {
            inputLeft[i] += this.outputLeft[i] * gainLeft;
            inputRight[i] += this.outputRight[i] * gainRight;
        }
    }
}
