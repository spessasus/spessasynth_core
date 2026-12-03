import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { DelayLine } from "../../../../dsp/delay_line";
import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { FadedGridRead } from "../../../../dsp/faded_read";
import { HARDWARE_RATE, DC_BLOCKER_HZ } from "../hardware";

/**
 * The step flanger's smoother after the held LFO: a one-pole of 3.2 ms (its pole per 32 kHz sample).
 */
const STEP_POLE = 8112 / 8192;

/**
 * The delay line of every chorus and flanger: the input plus the feedback through a DC blocker and a tone filter
 * into one line, read at several places that an LFO moves.
 *
 * Each read's delay is its pre delay plus its swing times the LFO curve. The curve is the triangle `t = |phase|`
 * (chorus) or `t^2` (flanger, which lingers near the pre delay). Each read has its own phase offset.
 * The feedback is read 0 one 32 kHz sample later, as on the hardware, where it is the previous sample's read.
 *
 * The hardware interpolates linearly between its 32 kHz samples, which cuts the highs of a moving read (-3.7 dB at
 * 12 kHz on average, measured on the SC-88Pro) but not of a still one. So the reads do the same: a mix of two
 * points one 32 kHz sample apart (`GridRead`). The feedback read is band-limited, as the all-pass read's phase drift in
 * the top octave would move a flanger's comb on every pass, and so are the other reads of a line whose reads are
 * summed with another line's into a near null (Space D).
 * @internal
 */
export class ModulatedDelay {
    /**
     * The reads of this sample.
     */
    public readonly output: Float64Array;
    /**
     * The tone filter in the loop (and the gain into the line), off by default.
     */
    public readonly tone: FirstOrderFilter;
    private readonly line: DelayLine;
    private readonly dcBlocker: FirstOrderFilter;
    private readonly stepSmoothing: number;
    /**
     * Each read's pre delay and swing in 32 kHz samples.
     */
    private readonly preDelays: Float64Array;
    private readonly swings: Float64Array;
    private readonly reads;
    private readonly feedbackRead;
    private readonly offsets: Float64Array;
    /**
     * This sample's place of each read on its swing, 0 to 1.
     */
    private readonly positions;
    /**
     * The smoothed triangle of each read.
     */
    private readonly smoothed: Float64Array;
    private smoothing = 1;
    private flanger = false;
    private feedback = 0;

    /**
     * @param sampleRate The sample rate.
     * @param memory The delay memory.
     * @param reads The number of reads.
     * @param maxDelay The longest delay of any read (pre delay plus swing), in ms.
     * @param bandLimited Whether the reads other than the feedback are band-limited too.
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        reads: number,
        maxDelay: number,
        bandLimited = false
    ) {
        // One 32 kHz sample in host samples
        const step = sampleRate / HARDWARE_RATE;
        this.stepSmoothing = 1 - STEP_POLE ** (1 / step);
        // Two more 32 kHz samples for the feedback's points
        this.line = memory.line(
            Math.ceil((maxDelay * sampleRate) / 1000 + 2 * step)
        );
        this.dcBlocker = new FirstOrderFilter(sampleRate);
        this.dcBlocker.setHighPass(DC_BLOCKER_HZ);
        this.tone = new FirstOrderFilter(sampleRate);
        this.output = new Float64Array(reads);
        this.preDelays = new Float64Array(reads);
        this.swings = new Float64Array(reads);
        this.reads = Array.from(
            { length: reads },
            () =>
                new FadedGridRead(
                    this.line,
                    sampleRate,
                    HARDWARE_RATE,
                    0,
                    bandLimited
                )
        );
        // The feedback is read before the write, so one host sample less
        this.feedbackRead = new FadedGridRead(
            this.line,
            sampleRate,
            HARDWARE_RATE,
            1,
            true
        );
        this.offsets = new Float64Array(reads);
        this.positions = new Float64Array(reads);
        this.smoothed = new Float64Array(reads);
    }

    /**
     * @param flanger The squared triangle instead of the triangle.
     */
    public setCurve(flanger: boolean) {
        this.flanger = flanger;
    }

    /**
     * @param on The DC blocker on the input, on by default (a cascaded line fed by another line's read has none).
     */
    public setDCBlocker(on: boolean) {
        if (on) this.dcBlocker.setHighPass(DC_BLOCKER_HZ);
        else this.dcBlocker.setOff();
    }

    /**
     * Sets the tone filter to a low or high pass. On the hardware they are bilinear one-poles at 32 kHz with byte
     * coefficients: the pole is C = round(128 c) and the gain A = round(64 (1 -+ c)). That rounding moves the corner
     * slightly and the pass band by up to 0.6 dB, both kept.
     * @param highPass A high pass instead of a low pass.
     * @param frequency The cutoff in Hz (the Cut column).
     * @param gain A gain on top.
     */
    public setTone(highPass: boolean, frequency: number, gain = 1) {
        const k = Math.tan((Math.PI * frequency) / HARDWARE_RATE);
        const c = (1 - k) / (1 + k);
        const pole = Math.round(128 * c);
        const corner =
            (Math.atan((128 - pole) / (128 + pole)) * HARDWARE_RATE) / Math.PI;
        if (highPass) {
            this.tone.setHighPass(
                corner,
                (gain * 2 * Math.round(64 * (1 + c))) / (128 + pole)
            );
        } else {
            this.tone.setLowPass(
                corner,
                (gain * 2 * Math.round(64 * (1 - c))) / (128 - pole)
            );
        }
    }

    /**
     * @param smooth Smooth the triangle of each read (the step flanger, whose LFO phase is held in steps).
     */
    public setStepSmoothing(smooth: boolean) {
        this.smoothing = smooth ? this.stepSmoothing : 1;
    }

    /**
     * @param read The read.
     * @param ms The delay at the bottom of the swing.
     */
    public setPreDelay(read: number, ms: number) {
        this.preDelays[read] = ms * 32;
        this.place(read);
    }

    /**
     * @param read The read.
     * @param ms The swing on top of the pre delay.
     */
    public setDepth(read: number, ms: number) {
        this.swings[read] = ms * 32;
        this.place(read);
    }

    /**
     * @param read The read.
     * @param degrees The LFO phase offset of the read.
     */
    public setPhase(read: number, degrees: number) {
        this.offsets[read] = degrees / 180;
    }

    /**
     * @param gain The feedback gain from read 0 (negative inverts).
     */
    public setFeedback(gain: number) {
        this.feedback = gain;
    }

    /**
     * @param x The input sample.
     * @param phase The LFO phase of this sample (-1 to 1).
     */
    public process(x: number, phase: number) {
        const { line, positions, smoothed, smoothing } = this;
        for (let i = 0; i < positions.length; i++) {
            let p = phase + this.offsets[i];
            if (p >= 1) p -= 2;
            const t = (smoothed[i] += smoothing * (Math.abs(p) - smoothed[i]));
            positions[i] = this.flanger ? t * t : t;
        }
        if (this.feedback !== 0) {
            x += this.feedback * this.feedbackRead.read(positions[0]);
        }
        line.write(this.tone.process(this.dcBlocker.process(x)));
        const { output, reads } = this;
        for (let i = 0; i < output.length; i++) {
            output[i] = reads[i].read(positions[i]);
        }
    }

    public clear() {
        this.line.clear();
        this.dcBlocker.clear();
        this.tone.clear();
        this.output.fill(0);
        this.smoothed.fill(0);
    }

    /**
     * Sets a read's delays, and the feedback's one 32 kHz sample later.
     * @param read The read.
     */
    private place(read: number) {
        const preDelay = this.preDelays[read];
        const swing = this.swings[read];
        this.reads[read].set(preDelay, swing);
        if (read === 0) this.feedbackRead.set(preDelay + 1, swing);
    }
}
