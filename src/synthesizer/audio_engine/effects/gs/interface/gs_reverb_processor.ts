import type { GSReverbParameter } from "../../../../../midi/parameters/gs_effects";
import type { SynthesizerEffect } from "../../synthesizer_effect";

/**
 * Reverb is an effect that adds reverberation to a sound, as you would hear in a concert
 * hall.
 *
 * This is a Roland GS-compatible reverb interface.
 *
 * It is used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
 *
 * {@link SpessaSynthProcessor} allows you to supply a custom reverb processor.
 * A custom reverb processor must implement this interface.
 *
 * ### Editing the parameters
 *
 * Editing the parameters can be done via GS/GM2 system exclusive messages.
 *
 * > **Tip**
 * >
 * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf) (p.79, 235-236) for more information.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSReverbProcessor
    extends GSReverbParameter, SynthesizerEffect<GSReverbParameter> {
    /**
     * Process the effect and **adds** it to the output.
     * @param input The input buffer to process. It always starts at index 0.
     * @param outputLeft The left output buffer.
     * @param outputRight The right output buffer.
     * @param startIndex The index to start mixing at into the output buffers.
     * @param sampleCount The amount of samples to mix. This will never be larger than {@link SynthProcessorOptions.maxBufferSize} of the parent {@link SpessaSynthProcessor} instance.
     */
    process(
        input: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        startIndex: number,
        sampleCount: number
    ): void;
}
