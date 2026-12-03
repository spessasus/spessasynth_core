import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { DelayLine } from "../../../../dsp/delay_line";
import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { FadedGridRead } from "../../../../dsp/faded_read";
import { HARDWARE_RATE, DC_BLOCKER_HZ } from "../hardware";

/**
 * The line of the delays: the input (with the feedback the effect adds to it) through a DC blocker into one line,
 * read at several taps. One tap feeds back through the HF damp.
 *
 * On the hardware the feedback is the damped tap of the previous sample. Here it is the tap read one 32 kHz sample
 * further back through its own copy of the damp, which is the same signal at every rate.
 * The taps the columns give are whole 32 kHz samples. A tap between them (Time Ctrl Delay's slewing one) mixes the
 * two neighbors linearly like the hardware (`GridRead`). The feedback tap reads band-limited, as the all-pass read's
 * phase drift in the top octave would add up over the repeats. A tap change crossfades unless
 * `setCrossfade` turned it off.
 * @internal
 */
export class Delay {
    /**
     * The reads of this sample, through the damp when `setDampTaps` is on.
     */
    public readonly output: Float64Array;
    private readonly line: DelayLine;
    private readonly dcBlocker: FirstOrderFilter;
    private readonly dampTaps: FirstOrderFilter[];
    private readonly dampFeedback: FirstOrderFilter;
    private readonly reads;
    /**
     * The tap that feeds back through the damp, and its read.
     */
    private readonly feedbackTap;
    private readonly feedbackRead;
    private crossfades = true;
    private damped = false;

    /**
     * @param sampleRate The sample rate.
     * @param memory The delay memory.
     * @param taps The number of taps.
     * @param maxDelay The longest tap in ms.
     * @param feedbackTap The tap that feeds back through the damp.
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        taps: number,
        maxDelay: number,
        feedbackTap = 0
    ) {
        // One 32 kHz sample in host samples
        const step = sampleRate / HARDWARE_RATE;
        this.line = memory.line(
            Math.ceil((maxDelay * sampleRate) / 1000 + 3 * step)
        );
        this.dcBlocker = new FirstOrderFilter(sampleRate);
        this.dcBlocker.setHighPass(DC_BLOCKER_HZ);
        this.dampTaps = new Array<FirstOrderFilter>();
        for (let i = 0; i < taps; i++) {
            this.dampTaps.push(new FirstOrderFilter(sampleRate));
        }
        this.dampFeedback = new FirstOrderFilter(sampleRate);
        this.output = new Float64Array(taps);
        this.reads = Array.from(
            { length: taps },
            () => new FadedGridRead(this.line, sampleRate, HARDWARE_RATE, 0)
        );
        this.feedbackTap = feedbackTap;
        // Read before the write, so one host sample less
        this.feedbackRead = new FadedGridRead(
            this.line,
            sampleRate,
            HARDWARE_RATE,
            1,
            true
        );
    }

    /**
     * @param tap The tap.
     * @param ms Its delay.
     */
    public setTap(tap: number, ms: number) {
        const samples = ms * 32;
        if (this.crossfades) {
            this.reads[tap].set(samples);
            // Its position is how many samples later the feedback reads
            if (tap === this.feedbackTap) this.feedbackRead.set(samples, 1);
        } else {
            this.reads[tap].jump(samples);
            if (tap === this.feedbackTap) this.feedbackRead.jump(samples, 1);
        }
    }

    /**
     * @param on Crossfade tap changes (on by default). Off for a tap that slews by itself.
     */
    public setCrossfade(on: boolean) {
        this.crossfades = on;
    }

    /**
     * @param on Damp every output tap (a single tap delay's echo is the damped one), not only the feedback.
     */
    public setDampTaps(on: boolean) {
        this.damped = on;
    }

    /**
     * @param frequency The HF damp corner in Hz, infinite for Bypass.
     */
    public setHFDamp(frequency: number) {
        for (const damp of this.dampTaps) {
            if (frequency === Infinity) damp.setOff();
            else damp.setDamp(frequency, HARDWARE_RATE);
        }
        if (frequency === Infinity) this.dampFeedback.setOff();
        else this.dampFeedback.setDamp(frequency, HARDWARE_RATE);
    }

    /**
     * The damped feedback tap some 32 kHz samples ago. Call it once per sample, before `process`.
     * @param samples How many 32 kHz samples back (the hardware's loop takes one).
     */
    public feedback(samples = 1) {
        return this.dampFeedback.process(this.feedbackRead.read(samples));
    }

    /**
     * @param x The input sample, the feedback included.
     */
    public process(x: number) {
        const { output, reads } = this;
        this.line.write(this.dcBlocker.process(x));
        for (let i = 0; i < output.length; i++) {
            const y = reads[i].read();
            output[i] = this.damped ? this.dampTaps[i].process(y) : y;
        }
    }

    public clear() {
        this.line.clear();
        this.dcBlocker.clear();
        for (const damp of this.dampTaps) damp.clear();
        this.dampFeedback.clear();
        this.output.fill(0);
    }
}
