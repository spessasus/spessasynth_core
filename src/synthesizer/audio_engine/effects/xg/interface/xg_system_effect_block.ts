import type {
    XGSystemEffectBlockSnapshot,
    XGSystemEffectParameter
} from "../../../../../midi/parameters/xg_effects";
import type { XGEffectBlock } from "./xg_effect_block";

/**
 * This interface represents a single XG system effect block.
 *
 * System effects are global and have a send level for each channel, always adding wet output into them.
 *
 * There are 3 System Effects:
 * - Reverb {@link XGReverbBlock}
 * - Chorus {@link XGChorusBlock}
 * - Variation (in system mode) {@link XGVariationBlock}
 *
 * @group Synthesizer.XG Effects
 */
export interface XGSystemEffectBlock<
    Snapshot extends XGSystemEffectBlockSnapshot = XGSystemEffectBlockSnapshot
>
    extends XGEffectBlock<Snapshot>, XGSystemEffectParameter {}
