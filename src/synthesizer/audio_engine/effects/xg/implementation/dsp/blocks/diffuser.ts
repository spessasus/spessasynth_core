import type { DelayMemory } from "../../../../dsp/delay_memory";
import { FADE_SECONDS, FadedRead } from "../../../../dsp/faded_read";
import { FLUSH } from "../../../../dsp/first_order_filter";
import { XG_GRID_RATE } from "../conversion";

/**
 * A Schroeder allpass, `(z^-D - g) / (1 - g z^-D)`: the density stages of the space types, which spread an echo into
 * a dense burst without coloring it. Its delay sits on the 44.1 kHz grid like the MU2000's, read like a `TappedLine`
 * tap. A stage that is off passes its input through.
 *
 * A new delay crossfades over 10 ms where the MU2000 jumps, from the old read to the new one inside the loop, and so
 * does a stage switched on or off, between its output and its input. A stage that is off does not write its line, so it
 * starts empty when it comes on. A new gain applies at once.
 * @internal
 */
export class Diffuser {
    private readonly line;
    private readonly read;
    /**
     * One 44.1 kHz sample in host samples.
     */
    private readonly step;
    private readonly fadeStep;
    private gain = 0;
    private on = false;
    /**
     * The weight of the stage's output, or -1 until the first sample after `clear`, which takes it from `on`.
     */
    private weight = -1;

    /**
     * @param sampleRate The sample rate.
     * @param memory The block's delay memory.
     * @param maxDelay The longest delay, in 44.1 kHz samples.
     * @param bandLimited Whether it reads band-limited (its echoes are heard one by one).
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        maxDelay: number,
        bandLimited = false
    ) {
        this.step = sampleRate / XG_GRID_RATE;
        this.fadeStep = 1 / (FADE_SECONDS * sampleRate);
        this.line = memory.line(Math.ceil(maxDelay * this.step) + 2);
        this.read = new FadedRead(this.line, sampleRate, bandLimited);
    }

    /**
     * @param samples The delay in 44.1 kHz samples.
     * @param gain The allpass gain g.
     * @param on False passes the input through.
     */
    public set(samples: number, gain: number, on: boolean) {
        this.gain = gain;
        if (on) {
            // Off, the line was not written, so it starts empty
            if (!this.on && this.weight === 0) this.line.clear();
            // The read comes before the line's write, so one host sample less
            this.read.set(Math.max(1, samples) * this.step - 1);
        }
        this.on = on;
    }

    public process(x: number) {
        if (this.weight === 1 && this.on) return this.run(x);
        if (this.weight === 0 && !this.on) return x;
        return this.fade(x);
    }

    public clear() {
        this.line.clear();
        this.weight = -1;
    }

    /**
     * The stage's output.
     * @param x The input.
     */
    private run(x: number) {
        const d = this.read.read();
        let w = x + this.gain * d;
        if (Math.abs(w) < FLUSH) w = 0;
        this.line.write(w);
        return d - this.gain * w;
    }

    /**
     * A sample while the stage is switched on or off.
     * @param x The input.
     */
    private fade(x: number) {
        if (this.weight < 0) {
            this.weight = this.on ? 1 : 0;
            return this.on ? this.run(x) : x;
        }
        const step = this.on ? this.fadeStep : -this.fadeStep;
        this.weight = Math.max(0, Math.min(1, this.weight + step));
        return x + this.weight * (this.run(x) - x);
    }
}
