import type { XGReverbBlock } from "../interface/xg_reverb_block";
import { DefaultXGSystemEffect } from "./system_effect";

/**
 * The default implementation for {@link XGReverbBlock}.
 *
 * The default type is HALL 1. Unknown types use the type with LSB 0, or NO EFFECT (silence) if that is missing too.
 *
 * @group Synthesizer.XG Effects
 * @sealed
 */
export class DefaultXGReverb
    extends DefaultXGSystemEffect
    implements XGReverbBlock
{
    /**
     * Constructs a new default XG reverb processor.
     * @param sampleRate The sample rate, in Hertz.
     * @param maxBufferSize The maximum buffer size the synthesizer can render at once.
     * Processing more samples than this is not supported and produces undefined output.
     */
    public constructor(sampleRate: number, maxBufferSize: number) {
        super("reverb", 0x01_00, 0x00_00, sampleRate, maxBufferSize);
    }

    public process(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        startIndex: number,
        sampleCount: number
    ) {
        this.run(inputLeft, inputRight, sampleCount, false);
        this.mixSystemEffect(outputLeft, outputRight, startIndex, sampleCount);
    }
}
