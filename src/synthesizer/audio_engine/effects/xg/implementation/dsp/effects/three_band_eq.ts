import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";
import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { SVFSection } from "../../../../dsp/svf_section";
import { eqFrequency, eqGain, eqQ } from "../conversion";

/**
 * One channel of the 3-band EQ: the low shelf, the mid peaking band and the high shelf. Each shelf is two equal
 * first order sections with half the gain each, which makes it steeper than one section.
 */
class ThreeBandChain {
    private readonly low1;
    private readonly low2;
    private readonly mid;
    private readonly high1;
    private readonly high2;

    public constructor(sampleRate: number) {
        this.low1 = new FirstOrderFilter(sampleRate);
        this.low2 = new FirstOrderFilter(sampleRate);
        this.mid = new SVFSection(sampleRate);
        this.high1 = new FirstOrderFilter(sampleRate);
        this.high2 = new FirstOrderFilter(sampleRate);
    }

    /**
     * @param p The type's parameters.
     */
    public set(p: Int16Array) {
        const lowFrequency = eqFrequency(p[5]);
        const lowGain = eqGain(p[0]) / 2;
        const highFrequency = eqFrequency(p[6]);
        const highGain = eqGain(p[4]) / 2;
        this.low1.setLowShelfPlateau(lowFrequency, lowGain);
        this.low2.setLowShelfPlateau(lowFrequency, lowGain);
        this.mid.setPeaking(eqFrequency(p[1]), eqQ(p[3]), eqGain(p[2]));
        this.high1.setHighShelfPlateau(highFrequency, highGain);
        this.high2.setHighShelfPlateau(highFrequency, highGain);
    }

    public process(x: number) {
        const low = this.low2.process(this.low1.process(x));
        return this.high2.process(this.high1.process(this.mid.process(low)));
    }

    public clear() {
        this.low1.clear();
        this.low2.clear();
        this.mid.clear();
        this.high1.clear();
        this.high2.clear();
    }
}

/**
 * 3BAND EQ (`4C 00`): a low shelf, a mid peaking band and a high shelf. In the mono input mode (the default) both
 * outputs carry the EQ'd average of the two inputs, in the stereo mode each side is EQ'd on its own (the S-YXG50
 * ignores the mode, the MU2000 does not). The output is the EQ'd input in both connections.
 * Parameters: 1 low gain, 2 mid frequency (100 Hz-10 kHz), 3 mid gain, 4 mid width (Q 1.0-12.0), 5 high gain,
 * 6 low frequency (50 Hz-2 kHz), 7 high frequency (500 Hz-16 kHz), 15 input mode (mono, stereo).
 * @internal
 */
export class XGThreeBandEQ extends XGEffect {
    protected readonly defaults = [
        70, 34, 60, 10, 70, 28, 46, 0, 0, 127, 0, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        0: [52, 76],
        1: [14, 54],
        2: [52, 76],
        3: [10, 120],
        4: [52, 76],
        5: [8, 40],
        6: [28, 58],
        14: [0, 1]
    } as const;
    private readonly left;
    private readonly right;
    private stereo = false;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.left = new ThreeBandChain(sampleRate);
        this.right = new ThreeBandChain(sampleRate);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        if (this.stereo) {
            for (let i = 0; i < sampleCount; i++) {
                outputLeft[i] = this.left.process(inputLeft[i]);
                outputRight[i] = this.right.process(inputRight[i]);
            }
            return;
        }
        for (let i = 0; i < sampleCount; i++) {
            const y = this.left.process(0.5 * (inputLeft[i] + inputRight[i]));
            outputLeft[i] = y;
            outputRight[i] = y;
        }
    }

    public clear() {
        this.left.clear();
        this.right.clear();
    }

    protected update() {
        const p = this.parameters;
        const stereo = p[14] === 1;
        // The right chain starts from silence when the mode turns stereo
        if (stereo && !this.stereo) this.right.clear();
        this.stereo = stereo;
        this.left.set(p);
        this.right.set(p);
    }
}
