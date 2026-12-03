import { Oversampler, OVERSAMPLER_LATENCY } from "../../../../dsp/oversampler";
import { XG_GRID_RATE } from "../conversion";

/**
 * The XG distortion's waveshaper: the mean of five hard clippers at full scale whose input gains step by the edge
 * factor, `(1/5) sum clamp(a x^j)` for j = 0-4. x = 1 clips all five at once, a plain hard clipper. x = 1.99 spreads
 * their thresholds over 24 dB, a soft knee built from straight lines (`edgeFactor`). The input gain is divided by the
 * curve's small-signal slope, so the edge only moves the knees and the small-signal gain stays the same.
 *
 * The MU2000 and the S-YXG50 run it at their own rate without oversampling, so it aliases. Here it runs at the host
 * rate, and at twice the rate below 44.1 kHz, where the aliasing would otherwise be much worse than the MU2000's. The
 * half band filters then delay it by `latency` host samples.
 * @internal
 */
export class ClipStack {
    /**
     * The delay of the stack in host samples (`OVERSAMPLER_LATENCY` when it runs at twice the rate, otherwise 0).
     */
    public readonly latency;
    /**
     * The gain in front of the stack, the small-signal slope divided out.
     */
    private gain = 1;
    /**
     * The edge factor x and its powers, the stage gains of clippers 2-5.
     */
    private x1 = 1;
    private x2 = 1;
    private x3 = 1;
    private x4 = 1;
    private readonly oversampler;

    public constructor(sampleRate: number) {
        this.oversampler = sampleRate < XG_GRID_RATE ? new Oversampler() : null;
        this.latency = this.oversampler ? OVERSAMPLER_LATENCY : 0;
    }

    /**
     * @param gain The small-signal gain of the stack.
     * @param x The edge factor, 1 to 1.99.
     */
    public set(gain: number, x: number) {
        this.x1 = x;
        this.x2 = x * x;
        this.x3 = this.x2 * x;
        this.x4 = this.x3 * x;
        const slope = (1 + this.x1 + this.x2 + this.x3 + this.x4) / 5;
        this.gain = gain / slope;
    }

    public process(x: number) {
        const a = this.gain * x;
        const oversampler = this.oversampler;
        if (oversampler) {
            oversampler.up(a);
            return oversampler.down(
                this.shape(oversampler.first),
                this.shape(oversampler.second)
            );
        }
        return this.shape(a);
    }

    public clear() {
        this.oversampler?.clear();
    }

    private shape(a: number) {
        return (
            0.2 *
            (Math.max(-1, Math.min(1, a)) +
                Math.max(-1, Math.min(1, a * this.x1)) +
                Math.max(-1, Math.min(1, a * this.x2)) +
                Math.max(-1, Math.min(1, a * this.x3)) +
                Math.max(-1, Math.min(1, a * this.x4)))
        );
    }
}
