import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";

/**
 * NO EFFECT (`00 00`): silence in both connections. In the variation block's insertion connection it mutes the part,
 * which the MU2000 does as well.
 * @internal
 */
export class XGNoEffect extends XGEffect {
    protected readonly defaults = [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        void inputLeft;
        void inputRight;
        outputLeft.fill(0, 0, sampleCount);
        outputRight.fill(0, 0, sampleCount);
    }

    public clear() {
        /* Nothing to clear */
    }

    protected update() {
        /* No parameters */
    }
}
