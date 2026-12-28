import type { XGEffectBlockSnapshot } from "../../../../../midi/parameters/xg_effects";
import type { SynthesizerEffect } from "../../synthesizer_effect";

/**
 * This is the base for all Yamaha XG effect interfaces.
 *
 * It represents a single effect block.
 *
 * There are 4 effect block types in XG:
 * - Reverb
 * - Chorus
 * - Variation
 * - Insertion
 *
 * @group Synthesizer.XG Effects
 */
export interface XGEffectBlock<
    Snapshot extends XGEffectBlockSnapshot = XGEffectBlockSnapshot
> extends SynthesizerEffect<Snapshot> {
    /**
     * Sets the type of the processor.
     * Per XG spec, BASIC EFFECT (LSB = 0) should be used if the exact match is missing.
     *
     * Type change should reset the parameters.
     * Fallback behavior (no BASIC EFFECT) is up to the implementation.
     *
     * @param type The 16-bit type value to use.
     */
    setType(type: number): void;

    /**
     * Gets the current 16-bit type of the processor.
     * @returns The 16-bit (`(MSB << 8) | LSB`) type of the processor used.
     */
    getType(): number;

    /**
     * Sets the given effect parameter to the given value.
     * @param param The parameter number (0-based).
     * @param value The value: 14-bit for two-byte params, 7-bit for single-byte params.
     */
    setParameter(param: number, value: number): void;
}
