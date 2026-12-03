import { allpassCoefficient, FLUSH } from "../../../../dsp/first_order_filter";
import { XG_GRID_RATE } from "../conversion";

/**
 * One sample of delay at 44.1 kHz: a plain delay there, at other rates the first order all-pass with the same delay
 * at low frequencies (see `AllpassChain`).
 * @internal
 */
export class SampleLag {
    private readonly a;
    private state = 0;

    public constructor(sampleRate: number) {
        this.a = allpassCoefficient(1, XG_GRID_RATE / sampleRate);
    }

    public process(x: number) {
        const y = this.state - this.a * x;
        const state = x + this.a * y;
        // A decaying state gets stuck among the subnormals, which are slow
        this.state = Math.abs(state) < FLUSH ? 0 : state;
        return y;
    }

    public clear() {
        this.state = 0;
    }
}

/**
 * The phaser's chain: first order all-passes `(z^-1 - a) / (1 - a z^-1)` that share one coefficient, between fixed
 * lags of one 44.1 kHz sample, with a feedback from the chain's output into its input.
 *
 * The MU2000 runs the chain at 44.1 kHz, where a lag is a plain sample of delay (an all-pass with `a = 0`). At other
 * rates every section keeps its delay at low frequencies: its `(1 - a) / (1 + a)` scales with 44.1 kHz over the host
 * rate, a lag included. The notches and resonances below a few kHz stay where the MU2000 puts them, and the top of the
 * sweep moves up a little at higher rates. A lag that is not a whole host sample makes the feedback loop delay-free,
 * so the loop is solved per sample (every section is linear in its input).
 *
 * Per sample: `setCoefficient` when the sweep moved, then `process`. The output of every section stays readable in
 * `taps`, the lags in front first. The swept sections share one coefficient, so a sweep step is one number.
 * @internal
 */
export class AllpassChain {
    /**
     * The output of each section this sample, in chain order.
     */
    public readonly taps;
    /**
     * The swept sections, and the most there can be.
     */
    private stages = 0;
    private readonly maxStages;
    private readonly lagsBefore;
    private readonly lagsAfter;
    /**
     * 44.1 kHz over the host rate.
     */
    private readonly scale;
    /**
     * The coefficient of the lags at this rate (0 at 44.1 kHz).
     */
    private readonly lag;
    /**
     * The coefficient of the swept sections.
     */
    private swept = 0;
    /**
     * The state of each section, `x[n-1] + a y[n-1]`.
     */
    private readonly states;
    private feedback = 0;

    /**
     * @param sampleRate The sample rate.
     * @param maxStages The most swept sections.
     * @param lagsBefore The 44.1 kHz sample lags in front of the swept sections.
     * @param lagsAfter The lags behind them.
     */
    public constructor(
        sampleRate: number,
        maxStages: number,
        lagsBefore: number,
        lagsAfter: number
    ) {
        this.scale = XG_GRID_RATE / sampleRate;
        this.lag = allpassCoefficient(1, this.scale);
        this.maxStages = maxStages;
        this.lagsBefore = lagsBefore;
        this.lagsAfter = lagsAfter;
        const length = maxStages + lagsBefore + lagsAfter;
        this.taps = new Float64Array(length);
        this.states = new Float64Array(length);
    }

    /**
     * @param stages The number of swept sections, at most the chain's `maxStages`.
     */
    public setStages(stages: number) {
        const count = Math.max(0, Math.min(this.maxStages, stages));
        if (count === this.stages) return;
        // Every section from the end of the shorter chain on starts over, as the lags behind move with the count
        // A longer chain turns the old lags into swept sections there, a shorter one moves the lags in
        const from = this.lagsBefore + Math.min(count, this.stages);
        this.states.fill(0, from);
        this.taps.fill(0, from);
        this.stages = count;
    }

    /**
     * @param gain The feedback from the chain's output into its input.
     */
    public setFeedback(gain: number) {
        this.feedback = gain;
    }

    /**
     * Sets the swept sections from the MU2000's coefficient at 44.1 kHz.
     * @param oneMinusA `1 - a` of the 44.1 kHz all-pass, 0-1.
     */
    public setCoefficient(oneMinusA: number) {
        this.swept = allpassCoefficient(oneMinusA, this.scale);
    }

    /**
     * Runs one sample through the chain.
     * @param x The input.
     * @returns The chain's output (the last section).
     */
    public process(x: number) {
        const { states: s, taps, feedback, lag, swept } = this;
        const first = this.lagsBefore;
        const end = first + this.stages;
        const length = end + this.lagsAfter;
        // Each section is y = s - a x, so the chain is gain * input + offset, which solves the loop
        let gain = 1;
        let offset = 0;
        for (let i = 0; i < length; i++) {
            const a = i >= first && i < end ? swept : lag;
            gain *= -a;
            offset = s[i] - a * offset;
        }
        const output = (gain * x + offset) / (1 - gain * feedback);
        let y = x + feedback * output;
        for (let i = 0; i < length; i++) {
            const a = i >= first && i < end ? swept : lag;
            const out = s[i] - a * y;
            const state = y + a * out;
            // A decaying state gets stuck among the subnormals, which are slow
            s[i] = Math.abs(state) < FLUSH ? 0 : state;
            taps[i] = out;
            y = out;
        }
        return y;
    }

    public clear() {
        this.states.fill(0);
        this.taps.fill(0);
    }
}
