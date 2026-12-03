import type { DelayLine } from "./delay_line";
import { FixedRead } from "./fixed_read";

/**
 * A read on the grid of a hardware's rate: at a delay in whole grid samples it reads that sample, between them it is
 * linear like the hardware's, so a moving read keeps the hardware's treble loss at any rate. Its delay is
 * `base + depth * position + depth2 * position2` grid samples, where the positions come with every read (an LFO, a
 * window) and the rest from `set`.
 *
 * Each of the two grid points is a `FixedRead` set when the read crosses a grid sample. A read that moves less than
 * one grid sample per host sample has one new point after a crossing, which starts at an interpolation weight near 0.
 * Most reads cross rarely, the pitch shifter's fastest (13 semitones up, 0.8 grid samples per host sample at 44.1 kHz)
 * on most samples. A read that jumps further has two new points: a deep and fast XG chorus sweep, the GS Time Ctrl
 * Delay moving to a far delay, the pitch shifter below 32 kHz and where its window starts over.
 * @internal
 */
export class GridRead {
    /**
     * One grid sample in host samples.
     */
    private readonly step;
    /**
     * Host samples taken off both points.
     */
    private readonly offset;
    private base = 0;
    private depth = 0;
    private depth2 = 0;
    /**
     * Whether the read sits on one grid sample, so its first point is all it reads.
     */
    private still = false;
    /**
     * The grid sample of the first point. NaN before the first read, which equals no grid sample.
     */
    private at = Number.NaN;
    /**
     * The two grid points, which trade places as the read moves.
     */
    private first;
    private second;

    /**
     * @param step One grid sample in host samples.
     * @param offset Host samples taken off both points (1 for a read before the line's write).
     * @param bandLimited Whether the points read band-limited (see `FixedRead`).
     */
    public constructor(step: number, offset: number, bandLimited = false) {
        this.step = step;
        this.offset = offset;
        this.first = new FixedRead(bandLimited);
        this.second = new FixedRead(bandLimited);
    }

    /**
     * @param base The delay at position 0, in grid samples.
     * @param depth How far position 1 moves it.
     * @param depth2 How far the second position at 1 moves it.
     */
    public set(base: number, depth = 0, depth2 = 0) {
        this.base = base;
        this.depth = depth;
        this.depth2 = depth2;
        this.still = depth === 0 && depth2 === 0 && Number.isInteger(base);
        if (this.still && base !== this.at) this.move(base);
    }

    /**
     * Reads the line once per sample.
     * @param line The line, written or not as `offset` says.
     * @param position The position on the depth.
     * @param position2 The position on the second depth.
     */
    public read(line: DelayLine, position = 0, position2 = 0) {
        if (this.still) return this.first.read(line);
        const delay =
            this.base + this.depth * position + this.depth2 * position2;
        const whole = Math.floor(delay);
        if (whole !== this.at) this.move(whole);
        const y = this.first.read(line);
        const fraction = delay - whole;
        // On a grid sample the second point weighs nothing
        if (fraction === 0) return y;
        return y + fraction * (this.second.read(line) - y);
    }

    /**
     * Moves the points to a new grid sample.
     * @param whole The grid sample of the first point.
     */
    private move(whole: number) {
        const { at, first, second } = this;
        this.at = whole;
        // A point newer than the newest sample reads that sample (the pitch shifter's early reads reach -1)
        const near = Math.max(0, whole * this.step - this.offset);
        const far = Math.max(0, (whole + 1) * this.step - this.offset);
        if (whole === at + 1) {
            // The second point becomes the first
            this.first = second;
            this.second = first;
            first.set(far);
        } else if (whole === at - 1) {
            // The first point becomes the second
            this.first = second;
            this.second = first;
            second.set(near);
        } else {
            first.set(near);
            second.set(far);
        }
    }
}
