import type { DelayMemory } from "../../../../dsp/delay_memory";
import { FadedGridRead } from "../../../../dsp/faded_read";
import { XG_GRID_RATE } from "../conversion";

/**
 * A delay line read by moving taps, like the XG choruses, flangers, symphonic, rotary speaker, tremolo and auto pan.
 * Each tap sits at `base + depth * position + depth2 * position2` samples of 44.1 kHz, where the effect sets the
 * positions (0 to 1) from its LFOs every sample. The MU2000 interpolates such a read linearly between whole 44.1 kHz
 * samples, so each tap reads on that grid (`GridRead`), which keeps its treble loss at any rate. Its grid points are
 * flat all-pass reads, like the MU2000's whole samples where a short interpolator's treble droop would add up in the
 * feedback loops. A line whose taps feed back strongly or add up reads band-limited instead, as the all-pass read's
 * phase drift in the top octave would show there.
 *
 * A change of a base or a depth crossfades over 10 ms where the MU2000 jumps. Per sample: set the positions, `read`
 * (the first `count` taps), then `write` the line's input (which may use those reads).
 * @internal
 */
export class ModulatedLine {
    /**
     * The reads of this sample, one per tap.
     */
    public readonly output;
    /**
     * Each tap's position on its first depth, 0 to 1, set by the effect before `read`.
     */
    public readonly position;
    /**
     * Each tap's position on its second depth, 0 to 1 (only the symphonic uses it).
     */
    public readonly position2;
    private readonly line;
    private readonly taps;
    private readonly longest;

    /**
     * @param sampleRate The sample rate.
     * @param memory The block's delay memory.
     * @param taps The number of taps.
     * @param maxDelay The longest delay of any tap, in 44.1 kHz samples.
     * @param bandLimited Whether the grid points read band-limited.
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        taps: number,
        maxDelay: number,
        bandLimited = false
    ) {
        const step = sampleRate / XG_GRID_RATE;
        this.longest = maxDelay;
        // Sized like a `TappedLine`, the linear read's older point is at most the whole 44.1 kHz sample above
        this.line = memory.line(Math.ceil(Math.ceil(maxDelay) * step) + 2);
        // The taps read before the line's input is written, so the newest sample is one host sample old
        this.taps = Array.from(
            { length: taps },
            () =>
                new FadedGridRead(
                    this.line,
                    sampleRate,
                    XG_GRID_RATE,
                    1,
                    bandLimited
                )
        );
        this.output = new Float64Array(taps);
        this.position = new Float64Array(taps);
        this.position2 = new Float64Array(taps);
    }

    /**
     * @param tap The tap.
     * @param base Its delay at position 0, in 44.1 kHz samples (at least one).
     * @param depth How far position 1 moves it, in 44.1 kHz samples.
     * @param depth2 How far `position2` 1 moves it.
     */
    public setTap(tap: number, base: number, depth: number, depth2 = 0) {
        const b = Math.max(1, base);
        if (b + depth + depth2 > this.longest) {
            throw new Error(
                `A tap reaching ${b + depth + depth2} samples is longer than the line's ${this.longest}.`
            );
        }
        this.taps[tap].set(b, depth, depth2);
    }

    /**
     * Reads the first `count` taps of this sample into `output`, before the line's input is written.
     * @param count How many taps to read.
     */
    public read(count: number) {
        const { taps, output, position, position2 } = this;
        for (let t = 0; t < count; t++) {
            output[t] = taps[t].read(position[t], position2[t]);
        }
    }

    /**
     * @param x This sample's input to the line.
     */
    public write(x: number) {
        this.line.write(x);
    }

    public clear() {
        this.line.clear();
        this.output.fill(0);
    }
}
