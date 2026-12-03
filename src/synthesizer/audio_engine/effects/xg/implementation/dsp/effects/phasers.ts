import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";
import { inputEQRanges } from "../blocks/input_eq";
import { AllpassChain, SampleLag } from "../blocks/allpass_chain";
import { feedbackGain, phaserSweep } from "../conversion";
import { XGSweepEffect } from "./sweep_effect";

/**
 * The PHASER 2 right side's offset against the left's, in the offset value (not in Hz). Nominally 15/16, measured
 * 0.93794 from offset 32 to 127, which keeps its feedback resonances where the MU2000's are.
 */
const RIGHT_OFFSET = 0.937_94;

/**
 * The ranges both phasers share: feedback, the input EQ and Dry/Wet.
 */
const COMMON_RANGES = {
    3: [1, 127],
    9: [1, 127],
    ...inputEQRanges(5)
} as const;

/**
 * PHASER 1 (`48 00`): the average of both inputs through one chain of 4-12 all-passes with the feedback from its
 * end. The MU2000 runs it as two halves with a sample of delay between them and reads the outputs a sample late, so
 * the chain has a lag in front and one behind. Diffusion 1 (stereo, the default) takes the left output one section
 * early and the right one inverted, Diffusion 0 (mono) gives both sides the end of the chain.
 * Parameters: 1 LFO frequency, 2 depth, 3 offset, 4 feedback, 6-9 input EQ, 10 Dry/Wet, 11 stages, 12 diffusion.
 * @internal
 */
export class XGPhaser1 extends XGSweepEffect {
    protected readonly defaults = [
        8, 111, 74, 104, 0, 28, 64, 46, 64, 64, 6, 1, 64, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        ...COMMON_RANGES,
        10: [4, 12],
        11: [0, 1]
    } as const;
    private readonly chain;
    /**
     * The lag of the left output, which leaves the chain a section early.
     */
    private readonly leftLag;
    private stereo = true;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.chain = new AllpassChain(sampleRate, 12, 1, 1);
        this.leftLag = new SampleLag(sampleRate);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, chain, leftLag, lfo, bottom, span, dry, wet, stereo } =
            this;
        const taps = chain.taps;
        // The left output's section: the lag in front, then all but the last all-pass
        const early = this.parameters[10] - 1;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            chain.setCoefficient(
                phaserSweep(bottom + span * Math.abs(lfo.process()))
            );
            const end = chain.process(0.5 * (l + r));
            const side = leftLag.process(taps[early]);
            outputLeft[i] = l * dry + (stereo ? side : end) * wet;
            outputRight[i] = r * dry + (stereo ? -end : end) * wet;
        }
    }

    public clear() {
        super.clear();
        this.chain.clear();
        this.leftLag.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        this.chain.setStages(p[10]);
        this.chain.setFeedback(feedbackGain(p[3]));
        this.stereo = p[11] === 1;
    }
}

/**
 * PHASER 2 (`48 08`): a chain of 3-6 all-passes per side, each with its own feedback from its end and read a sample
 * late. The right side sweeps from 0.938 of the offset (`RIGHT_OFFSET`), and its LFO is the left triangle shifted by
 * the phase difference and folded back into its range, like the MU2000's: 64 is none, 4 and 124 are a true 180
 * degrees, but 34 and 94 (-90 and +90) sweep half the range at twice the rate.
 * Parameters: 1 LFO frequency, 2 depth, 3 offset, 4 feedback, 6-9 input EQ, 10 Dry/Wet, 11 stages,
 * 13 LFO phase difference.
 * @internal
 */
export class XGPhaser2 extends XGSweepEffect {
    protected readonly defaults = [
        8, 111, 74, 108, 0, 28, 64, 46, 64, 64, 5, 1, 4, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        ...COMMON_RANGES,
        10: [3, 6],
        12: [4, 124]
    } as const;
    private readonly left;
    private readonly right;
    /**
     * The right side's sweep bottom and span, in values of parameter 3.
     */
    private rightBottom = 0;
    private rightSpan = 0;
    /**
     * The phase difference in half cycles of the triangle (-1 to 1).
     */
    private shift = 0;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.left = new AllpassChain(sampleRate, 6, 0, 1);
        this.right = new AllpassChain(sampleRate, 6, 0, 1);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, lfo, bottom, span, dry, wet, shift } = this;
        const { rightBottom, rightSpan } = this;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const triangle = Math.abs(lfo.process());
            // The right triangle is the left one moved and folded at both ends, not a phase shift
            let folded = triangle + shift;
            if (folded < 0) folded = -folded;
            else if (folded > 1) folded = 2 - folded;
            left.setCoefficient(phaserSweep(bottom + span * triangle));
            right.setCoefficient(phaserSweep(rightBottom + rightSpan * folded));
            outputLeft[i] = l * dry + left.process(l) * wet;
            outputRight[i] = r * dry + right.process(r) * wet;
        }
    }

    public clear() {
        super.clear();
        this.left.clear();
        this.right.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        const feedback = feedbackGain(p[3]);
        this.left.setStages(p[10]);
        this.left.setFeedback(feedback);
        this.right.setStages(p[10]);
        this.right.setFeedback(feedback);
        this.rightBottom = RIGHT_OFFSET * p[2];
        this.rightSpan = ((127 - this.rightBottom) * p[1]) / 127;
        // 3 degrees per step from 64, so 60 steps are half a cycle
        this.shift = (p[12] - 64) / 60;
    }
}
