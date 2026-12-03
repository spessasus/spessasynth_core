import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { DelayLine } from "../../../../dsp/delay_line";
import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { FadedGridRead } from "../../../../dsp/faded_read";
import { HARDWARE_RATE, DC_BLOCKER_HZ } from "../hardware";

/**
 * The longest window (mode 4) in ms.
 */
const MAX_WINDOW_MS = 256;

/**
 * The pitch shifters: one line, one or more voices. Each voice is a ramp through a window: two reads half a window
 * apart move at `1 - ratio` samples per sample (down for a higher pitch) and jump back by a window at its end.
 * Each read's gain is a triangle of its window position (0 where it jumps), so the two crossfade linearly.
 * Every voice has a second pair of reads one 32 kHz sample earlier, for an output that runs ahead of the line (the
 * shared stage's left output of the mono types). Voice 0 can feed back. Each read is linear between 32 kHz samples
 * like the hardware's (`GridRead`).
 * @internal
 */
export class PitchShifter {
    /**
     * Each voice's output this sample, at the line's timing.
     */
    public readonly output: Float64Array;
    /**
     * Each voice's output one 32 kHz sample ahead.
     */
    public readonly early: Float64Array;
    private readonly line: DelayLine;
    private readonly dcBlocker: FirstOrderFilter;
    /**
     * One 32 kHz sample in host samples.
     */
    private readonly step: number;
    /**
     * Two reads half a window apart per voice, for its output and for its early output, and for the feedback (read
     * before the write).
     */
    private readonly reads;
    private readonly earlyReads;
    private readonly feedbackReads;
    /**
     * Per voice: the window position (0-1) of its first read, its step per host sample, the window and the pre delay
     * in 32 kHz samples.
     */
    private readonly phases: Float64Array;
    private readonly increments: Float64Array;
    private readonly windows: Float64Array;
    private readonly preDelays: Float64Array;
    private feedback = 0;

    /**
     * @param sampleRate The sample rate.
     * @param memory The delay memory.
     * @param voices The number of voices.
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        voices: number
    ) {
        this.step = sampleRate / HARDWARE_RATE;
        // 100 ms of pre delay plus the window, read past 256 ms too (SC-VA wraps there)
        this.line = memory.line(
            Math.ceil(
                ((100 + MAX_WINDOW_MS) * sampleRate) / 1000 + 3 * this.step
            )
        );
        this.dcBlocker = new FirstOrderFilter(sampleRate);
        this.dcBlocker.setHighPass(DC_BLOCKER_HZ);
        this.output = new Float64Array(voices);
        this.early = new Float64Array(voices);
        this.phases = new Float64Array(voices);
        this.increments = new Float64Array(voices);
        this.windows = new Float64Array(voices);
        this.preDelays = new Float64Array(voices);
        const reads = (length: number, offset: number) =>
            Array.from(
                { length },
                () =>
                    new FadedGridRead(
                        this.line,
                        sampleRate,
                        HARDWARE_RATE,
                        offset
                    )
            );
        this.reads = reads(2 * voices, 0);
        this.earlyReads = reads(2 * voices, 0);
        this.feedbackReads = reads(2, 1);
    }

    /**
     * @param voice The voice.
     * @param ratio The pitch ratio (2 is an octave up).
     * @param window The window in ms (64 to 256 by mode).
     */
    public setVoice(voice: number, ratio: number, window: number) {
        this.windows[voice] = window * 32;
        this.increments[voice] = (1 - ratio) / (window * 32 * this.step);
        this.place(voice);
    }

    /**
     * @param voice The voice.
     * @param ms The pre delay.
     */
    public setPreDelay(voice: number, ms: number) {
        this.preDelays[voice] = ms * 32;
        this.place(voice);
    }

    /**
     * @param gain The feedback gain of voice 0 (its output one 32 kHz sample ago back into the input).
     */
    public setFeedback(gain: number) {
        this.feedback = gain;
    }

    /**
     * @param x The input sample.
     */
    public process(x: number) {
        const { line, step, phases, increments } = this;
        for (let v = 0; v < phases.length; v++) {
            let phase = phases[v] + increments[v];
            phase -= Math.floor(phase);
            phases[v] = phase;
        }
        if (this.feedback !== 0) {
            // The output of one 32 kHz sample ago, at the window position then
            let phase = phases[0] - increments[0] * step;
            phase -= Math.floor(phase);
            x += this.feedback * this.voice(this.feedbackReads, 0, phase);
        }
        line.write(this.dcBlocker.process(x));
        for (let v = 0; v < phases.length; v++) {
            this.output[v] = this.voice(this.reads, v, phases[v]);
            // The output of one 32 kHz sample later, so the window position then too
            let ahead = phases[v] + increments[v] * step;
            ahead -= Math.floor(ahead);
            this.early[v] = this.voice(this.earlyReads, v, ahead);
        }
    }

    public clear() {
        this.line.clear();
        this.dcBlocker.clear();
        // Both reads start mid-way, the first at the top of its triangle
        this.phases.fill(0.5);
        this.output.fill(0);
        this.early.fill(0);
    }

    /**
     * Sets the reads of a voice: the window is their depth, the early ones one 32 kHz sample before the output's and
     * the feedback's one after them.
     * @param v The voice.
     */
    private place(v: number) {
        const preDelay = this.preDelays[v];
        const window = this.windows[v];
        for (let i = 0; i < 2; i++) {
            this.reads[2 * v + i].set(preDelay, window);
            this.earlyReads[2 * v + i].set(preDelay - 1, window);
            if (v === 0) this.feedbackReads[i].set(preDelay + 1, window);
        }
    }

    /**
     * The crossfaded reads of a voice.
     * @param reads The reads.
     * @param v The voice.
     * @param phase The first read's window position.
     */
    private voice(reads: FadedGridRead[], v: number, phase: number) {
        const other = phase < 0.5 ? phase + 0.5 : phase - 0.5;
        const gain = 1 - Math.abs(2 * phase - 1);
        return (
            gain * reads[2 * v].read(phase) +
            (1 - gain) * reads[2 * v + 1].read(other)
        );
    }
}
