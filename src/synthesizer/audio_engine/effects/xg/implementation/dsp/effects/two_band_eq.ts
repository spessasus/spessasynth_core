import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";

/**
 * 2BAND EQ (`4D 00`): a stereo first order low and high shelf (the input EQ of the other types on its own), the
 * output is the EQ'd input in both connections.
 * Parameters: 1 low frequency (32 Hz-2 kHz), 2 low gain, 3 high frequency (500 Hz-16 kHz), 4 high gain.
 * @internal
 */
export class XGTwoBandEQ extends XGEffect {
    // The XG specification's defaults have values for parameters 11-13 too, which the type does not use
    // They stay, so a snapshot of the defaults matches the specification's table
    protected readonly defaults = [
        28, 70, 46, 70, 0, 0, 0, 0, 0, 127, 34, 64, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = inputEQRanges(0);
    private readonly eq;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 0);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const eq = this.eq;
        for (let i = 0; i < sampleCount; i++) {
            outputLeft[i] = eq.processLeft(inputLeft[i]);
            outputRight[i] = eq.processRight(inputRight[i]);
        }
    }

    public clear() {
        this.eq.clear();
    }

    protected update() {
        this.eq.set(this.parameters);
    }
}
