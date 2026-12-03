import type { DelayMemory } from "../../../../dsp/delay_memory";
import { FadedRead } from "../../../../dsp/faded_read";
import { XG_GRID_RATE } from "../conversion";

/**
 * Which taps of a `TappedLine` read more than one sample.
 */
interface TappedLineOptions {
    /**
     * The taps that also read the sample one 44.1 kHz sample after them (`later`).
     */
    later?: readonly number[];
    /**
     * The taps that read band-limited (see `FixedRead`), with their later reads, or a flag for all taps.
     */
    bandLimited?: readonly number[] | boolean;
}

/**
 * A delay line read by fixed taps: the XG delays, the reverb lines and pre delays, the reflection line. The MU2000
 * reads its taps at whole 44.1 kHz samples without interpolation, so the taps here sit on that grid: at 44.1 kHz they
 * read whole samples directly, at other rates the same instants between samples, flat like the MU2000's whole
 * samples. The nearest whole host sample is not enough there: the loops and taps of a reverb then sit up to half a
 * sample off, which moves its modes against each other, and at 48 kHz the decay of a reverb fed by its pre delay comb
 * is up to 10 % off in some octaves.
 *
 * The later taps also read the sample one grid step after them (`later`), which the delays' High Damp averages in.
 *
 * A tap change crossfades over 10 ms where the MU2000 jumps. Per sample: `read` the taps, then `write` the line's input
 * (which may use those reads).
 * @internal
 */
export class TappedLine {
    /**
     * The reads of this sample, one per tap.
     */
    public readonly output;
    /**
     * The reads one 44.1 kHz sample later than `output`, one per later tap in the order given.
     */
    public readonly later;
    private readonly line;
    /**
     * One 44.1 kHz sample in host samples.
     */
    private readonly step;
    private readonly taps;
    /**
     * The later reads and the tap of each.
     */
    private readonly laterReads;
    private readonly laterTaps;
    /**
     * The taps read (`setReadCount`), and whether the later reads are (`setLaterReads`).
     */
    private count;
    private laterOn = true;

    /**
     * @param sampleRate The sample rate.
     * @param memory The block's delay memory.
     * @param taps The number of taps.
     * @param maxDelay The longest delay of any tap, in 44.1 kHz samples.
     * @param options The taps with later reads and the band-limited ones.
     */
    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        taps: number,
        maxDelay: number,
        options: TappedLineOptions = {}
    ) {
        const { later = [], bandLimited = [] } = options;
        const step = sampleRate / XG_GRID_RATE;
        this.step = step;
        // The later reads reach one grid sample further
        this.line = memory.line(
            Math.ceil((maxDelay + (later.length > 0 ? 1 : 0)) * step) + 2
        );
        const read = (tap: number) =>
            new FadedRead(
                this.line,
                sampleRate,
                typeof bandLimited === "boolean"
                    ? bandLimited
                    : bandLimited.includes(tap)
            );
        this.taps = Array.from({ length: taps }, (_, tap) => read(tap));
        this.laterReads = later.map((tap) => read(tap));
        this.laterTaps = later;
        this.count = taps;
        this.output = new Float64Array(taps);
        this.later = new Float64Array(later.length);
    }

    /**
     * @param tap The tap.
     * @param samples Its delay in whole 44.1 kHz samples (at least one).
     */
    public setTap(tap: number, samples: number) {
        // The taps read before the line's input is written, so the newest sample is one host sample old
        const delay = Math.max(1, samples) * this.step - 1;
        this.taps[tap].set(delay);
        const { laterTaps } = this;
        for (let i = 0; i < laterTaps.length; i++) {
            if (laterTaps[i] === tap) this.laterReads[i].set(delay + this.step);
        }
    }

    /**
     * @param count Only the taps under this index are read from now on (the later reads follow `setLaterReads`).
     */
    public setReadCount(count: number) {
        this.count = count;
    }

    /**
     * @param on Whether the later reads are read from now on (off where the type weighs them 0).
     */
    public setLaterReads(on: boolean) {
        this.laterOn = on;
    }

    /**
     * Reads the taps of this sample into `output` (and `later`), before the line's input is written.
     */
    public read() {
        const { taps, output, count } = this;
        for (let i = 0; i < count; i++) output[i] = taps[i].read();
        if (!this.laterOn) return;
        const { later, laterReads } = this;
        for (let i = 0; i < later.length; i++) {
            later[i] = laterReads[i].read();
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
        this.later.fill(0);
    }
}
