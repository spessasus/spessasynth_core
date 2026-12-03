import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";

/**
 * THRU (`40 00`, and `00 00` in the insertion blocks): the input unchanged. In the system connection the MU2000
 * returns it like any other type, so it is the input there too (the level reference of every system type).
 * @internal
 */
export class XGThru extends XGEffect {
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
        for (let i = 0; i < sampleCount; i++) {
            outputLeft[i] = inputLeft[i];
            outputRight[i] = inputRight[i];
        }
    }

    public clear() {
        /* Nothing to clear */
    }

    protected update() {
        /* No parameters */
    }
}
