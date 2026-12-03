import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import { LFO } from "../../../../dsp/lfo";
import { InputEQ } from "../blocks/input_eq";
import { LFO_START, lfoFrequency } from "../conversion";

/**
 * The base of the phasers and the auto wah: the stereo input EQ (parameters 6-9), which colors the dry path as well,
 * the equal power Dry/Wet (parameter 10) and the sweep. The LFO is a triangle in the value of parameter 3 (the
 * phasers' offset, the auto wah's cutoff): it runs from that value up toward 127 by the depth (parameter 2), and
 * starts halfway up, rising. Each type turns the swept value into its filter (`phaserSweep`, `wahCutoff`).
 * @internal
 */
export abstract class XGSweepEffect extends XGEffect {
    protected readonly mixLaw = XGMixLaws.equalPower;
    protected readonly eq;
    protected readonly lfo;
    /**
     * The sweep's bottom and its span, in values of parameter 3.
     */
    protected bottom = 0;
    protected span = 0;

    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 5);
        this.lfo = new LFO(sampleRate);
    }

    public clear() {
        this.eq.clear();
        this.lfo.phase = LFO_START;
    }

    protected update() {
        const p = this.parameters;
        this.eq.set(p);
        this.lfo.setRate(lfoFrequency(p[0]));
        this.bottom = p[2];
        this.span = ((127 - p[2]) * p[1]) / 127;
    }
}
