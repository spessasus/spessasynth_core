/**
 * A snapshot of a {@link XGEffectBlock}.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGEffectBlockSnapshot {
    /**
     * The type of the processor.
     * Per XG spec, BASIC EFFECT (LSB = 0) will be used if the exact match is missing.
     * If both are missing, fallback will be used.
     * The newly selected processor is reset to its type defaults,
     * mirroring the GS insertion behavior.
     */
    type: number;

    /**
     * The 16 parameter values for this effect block (14-bit wide params, 7-bit single-byte params).
     */
    params: Int16Array;
}

/**
 * Parameters for an XG system effect.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGSystemEffectParameter {
    /**
     * The return (level) of the effect.
     * 0 is silence (-Inf dB), 64 is normal (0 dB) and 127 is double the volume (+6 dB).
     */
    return: number;
    /**
     * The stereo panning of this effect.
     * 1 is hard left, 64 is center, 127 is hard right.
     */
    pan: number;
}
/**
 * A snapshot of a {@link XGSystemEffectBlock}.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGSystemEffectBlockSnapshot
    extends XGSystemEffectParameter, XGEffectBlockSnapshot {}

/**
 * Parameters for the XG chorus effect.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGChorusParameter extends XGSystemEffectParameter {
    /**
     * The amount of chorus being sent to the reverb effect.
     *
     * 0 is none, 64 is 0 dB and 127 is +6 dB. The send follows the block's pan, so at the center each side gets -3 dB.
     */
    sendToReverb: number;
}
/**
 * A snapshot of a {@link XGChorusBlock}.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGChorusBlockSnapshot
    extends XGChorusParameter, XGSystemEffectBlockSnapshot {}

/**
 * Parameters for the XG insertion effect.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGInsertionParameter {
    /**
     * The part routed through the insertion effect, as the message sent it: 0-63 count from the group of 4 ports
     * the message came from, 64-127 mean no part.
     *
     * The synthesizer routes the part it resolved when the message arrived, so this value alone doesn't
     * decide the routing (a custom block only stores it).
     */
    partNumber: number;
}
/**
 * A snapshot of a {@link XGInsertionBlock}.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGInsertionBlockSnapshot
    extends XGInsertionParameter, XGEffectBlockSnapshot {}

/**
 * Variation connection mode:
 * - `system` routes all channels via sends (like reverb and chorus).
 * - `insertion` routes the single part its part number reached straight through.
 *
 * @group Synthesizer.XG Effects
 */
export type XGVariationConnection = "system" | "insertion";
/**
 * Parameters for the XG variation effect.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGVariationParameter
    extends XGSystemEffectParameter, XGInsertionParameter {
    /**
     * Indicates if variation is in the insertion mode (CONNECTION).
     * If `false`, then variation is in the `system` mode.
     *
     * The two connection modes work as follows:
     * - `system` routes all channels via sends (like reverb and chorus).
     * - `insertion` routes the single part its part number reached straight through
     *   (the synthesizer resolves it when the message arrives, a custom block's `partNumber` is only stored).
     *   Note that variation is processed last, after all insertion effects.
     */
    insertionMode: boolean;

    /**
     * The amount of variation being sent to the reverb effect.
     *
     * 0 is none, 64 is 0 dB and 127 is +6 dB. The send follows the block's pan, so at the center each side gets -3 dB.
     *
     * > **Note**
     * >
     * > This is only active in the `system` mode.
     */
    sendToReverb: number;

    /**
     * The amount of variation being sent to the chorus effect.
     *
     * 0 is none, 64 is 0 dB and 127 is +6 dB. The send follows the block's pan, so at the center each side gets -3 dB.
     *
     * > **Note**
     * >
     * > This is only active in the `system` mode.
     */
    sendToChorus: number;
}
/**
 * A snapshot of a {@link XGVariationBlock}.
 *
 * @group Synthesizer.XG Effects
 */
export interface XGVariationBlockSnapshot
    extends
        XGVariationParameter,
        XGSystemEffectBlockSnapshot,
        XGInsertionBlockSnapshot {}
