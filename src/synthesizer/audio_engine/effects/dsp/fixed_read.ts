import {
    type DelayLine,
    SINC_NEWER,
    sincRow,
    WRITTEN_MASK
} from "./delay_line";
import { FLUSH } from "./first_order_filter";

/**
 * A read at a fixed delay. A whole delay reads its sample, a delay between samples reads through one of two reads,
 * both flat in level, so a loop keeps its decay and a tap its level at every frequency:
 *
 * - The all-pass read, the cheap one: a first order Thiran all-pass, `(eta + z^-1) / (1 + eta z^-1)`, on two
 * neighboring samples. Only the phase delay of the top octave drifts, toward one sample at Nyquist (at 48 kHz up
 * to 0.35 samples at 16 kHz). A 4-point Lagrange read, the other cheap choice, droops up to 3.3 dB at 16 kHz there,
 * which a loop compounds on every pass. The line delays the whole samples and the all-pass the remaining 0.5 to 1.5,
 * where its pole stays within 1/3 and a transient dies within a few samples.
 * - The band-limited read (`DelayLine.readSincRow`), flat and exact in phase up to 0.28 of the rate (0.14 dB at 18 kHz
 * at 48 kHz) at several times the cost. It serves where reads add up coherently (close reflections, two taps of one
 * line) or go around a loop many times (a strong feedback, a pre delay comb), so that the all-pass read's drift would
 * show. Close to the newest sample it is a `NearRead`.
 *
 * The figures in this file are computed from the reads' responses at the worst fraction.
 * @internal
 */
export class FixedRead {
    /**
     * The read of a short band-limited delay, null for the all-pass read.
     */
    private readonly near;
    /**
     * Whether the delay is whole samples, and the newest sample read.
     */
    private whole = true;
    private at = 0;
    /**
     * The row of the band-limited read (`sincRow`), or -1 for another read.
     */
    private row = -1;
    private eta = 0;
    /**
     * The all-pass read's delay.
     */
    private delay = 0;
    /**
     * The all-pass read's last output.
     */
    private state = 0;
    /**
     * The line's `written` at the next read if the all-pass read misses no sample.
     */
    private next = -1;

    /**
     * @param bandLimited Reads through the band-limited read instead of the all-pass read.
     */
    public constructor(bandLimited = false) {
        this.near = bandLimited ? new NearRead() : null;
    }

    /**
     * @param delay The delay in samples from the newest sample. The all-pass read delays at least half a sample, so
     * under a quarter it reads the newest sample instead and from a quarter on half a sample.
     */
    public set(delay: number) {
        this.next = -1;
        this.row = -1;
        const floor = Math.floor(delay);
        this.whole = floor === delay;
        if (this.whole) {
            this.at = floor;
        } else if (this.near) {
            if (floor >= SINC_NEWER) {
                this.at = floor - SINC_NEWER;
                this.row = sincRow(delay - floor);
            } else {
                this.near.set(delay);
            }
        } else if (delay < 0.25) {
            this.whole = true;
            this.at = 0;
        } else {
            this.delay = Math.max(0.5, delay);
            this.at = Math.floor(this.delay - 0.5);
            const fraction = this.delay - this.at;
            this.eta = (1 - fraction) / (1 + fraction);
        }
    }

    /**
     * Reads the line once per sample.
     * @param line The line.
     */
    public read(line: DelayLine) {
        if (this.whole) return line.read(this.at);
        return this.row >= 0
            ? line.readSincRow(this.at, this.row)
            : this.readOther(line);
    }

    /**
     * Reads through the all-pass read, or a short band-limited delay. Its own method, so `read` stays small enough for
     * V8 to inline.
     * @param line The line.
     */
    private readOther(line: DelayLine) {
        if (this.near) return this.near.read(line);
        if (line.written !== this.next) {
            // After a new delay, a cleared line or a pause the last output is what the line had there, read linearly
            // The read then starts with a transient under the linear read's error that dies within a few samples
            this.state = line.readLinear(this.delay + 1);
        }
        this.next = (line.written + 1) & WRITTEN_MASK;
        const y =
            line.read(this.at + 1) +
            this.eta * (line.read(this.at) - this.state);
        // A decaying state gets stuck among the subnormals, which are slow
        this.state = Math.abs(y) < FLUSH ? 0 : y;
        return y;
    }
}

/**
 * The read of a band-limited delay under `SINC_NEWER` samples, too close to the newest sample for `readSincRow`: a
 * Lagrange read through the most points that can be centered on the delay, 8 from 3 samples on (1.3 dB down at 16 kHz
 * at 48 kHz), 4 from one sample on and 3 under that (up to 3.6 dB down at 16 kHz at 48 kHz). Four points under one
 * sample are off center and amplify by up to 1.5 dB, which a strong feedback turns into growth.
 */
class NearRead {
    /**
     * The newest of the points, how many there are and their weights.
     */
    private first = 0;
    private points = 0;
    private readonly weights = new Float64Array(8);

    /**
     * @param delay The delay in samples. A negative one reads the newest sample.
     */
    public set(delay: number) {
        const whole = Math.floor(delay);
        if (whole >= 3) {
            this.first = whole - 3;
            this.points = 8;
        } else if (whole >= 1) {
            this.first = whole - 1;
            this.points = 4;
        } else {
            this.first = 0;
            this.points = 3;
        }
        const t = Math.max(0, delay - this.first);
        for (let j = 0; j < this.points; j++) {
            let w = 1;
            for (let m = 0; m < this.points; m++)
                if (m !== j) w *= (t - m) / (j - m);
            this.weights[j] = w;
        }
    }

    public read(line: DelayLine) {
        const { first, points, weights } = this;
        let y = 0;
        for (let j = 0; j < points; j++) y += weights[j] * line.read(first + j);
        return y;
    }
}
