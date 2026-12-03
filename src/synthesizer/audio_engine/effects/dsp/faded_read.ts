import { type DelayLine, WRITTEN_MASK } from "./delay_line";
import { FixedRead } from "./fixed_read";
import { GridRead } from "./grid_read";

/**
 * How long a new delay fades in.
 */
export const FADE_SECONDS = 0.01;

/**
 * A read whose delay crossfades when it changes: the old read fades out while the new one fades in, so a change while
 * playing does not click. A change waits for a running fade, so a sweep becomes a chain of fades. A change applies at
 * once on an empty line (after a type select or a reset), and when the read pauses before the change has faded in.
 * @internal
 */
abstract class Faded<Read> {
    protected readonly line;
    /**
     * The read with the settings in use, and the one before it, which fades out.
     */
    protected current;
    protected previous;
    /**
     * Whether a fade runs or waits, so `read` has to do more than read `current`.
     */
    protected changing = false;
    private waiting = false;
    /**
     * The line's `written` at the last step of a fade, or when the change that started it came.
     */
    private seen = 0;
    /**
     * The weight of `current` (`previous` gets the rest), 1 when no fade runs.
     */
    private gain = 1;
    private readonly step;

    protected constructor(
        line: DelayLine,
        sampleRate: number,
        current: Read,
        previous: Read
    ) {
        this.line = line;
        this.step = 1 / (FADE_SECONDS * sampleRate);
        this.current = current;
        this.previous = previous;
    }

    /**
     * Applies the settings of this read to one of its two reads.
     * @param read The read.
     */
    protected abstract apply(read: Read): void;

    /**
     * Takes new settings: at once on an empty line, through a fade otherwise.
     */
    protected change() {
        if (this.line.empty) {
            this.applyNow();
        } else {
            if (!this.changing) this.seen = this.line.written;
            this.waiting = true;
            this.changing = true;
        }
    }

    /**
     * Takes the settings without a fade.
     */
    protected applyNow() {
        this.waiting = false;
        this.changing = false;
        this.gain = 1;
        this.apply(this.current);
    }

    /**
     * Steps the fade, for a sample while `changing`.
     * @returns The weight of `current` this sample, or 1 if no fade runs.
     */
    protected fade() {
        const { written } = this.line;
        const samples = (written - this.seen) & WRITTEN_MASK;
        this.seen = written;
        if (samples > 1) {
            // The read paused, so it starts with the latest settings
            this.applyNow();
            return 1;
        }
        if (this.gain === 1) {
            if (!this.waiting) {
                this.changing = false;
                return 1;
            }
            this.waiting = false;
            const read = this.previous;
            this.previous = this.current;
            this.current = read;
            this.apply(read);
            this.gain = 0;
        }
        const { gain } = this;
        this.gain = Math.min(1, gain + this.step);
        return gain;
    }
}

/**
 * A `FixedRead` whose delay crossfades when it changes.
 * @internal
 */
export class FadedRead extends Faded<FixedRead> {
    private delay = 0;

    /**
     * @param line The line it reads.
     * @param sampleRate The sample rate.
     * @param bandLimited Whether it reads band-limited (see `FixedRead`).
     */
    public constructor(
        line: DelayLine,
        sampleRate: number,
        bandLimited = false
    ) {
        super(
            line,
            sampleRate,
            new FixedRead(bandLimited),
            new FixedRead(bandLimited)
        );
    }

    /**
     * @param delay The delay in samples from the newest sample.
     */
    public set(delay: number) {
        // An empty line gives up a running fade, even back to the same delay
        if (delay === this.delay && !this.line.empty) return;
        this.delay = delay;
        this.change();
    }

    /**
     * Reads the line once per sample.
     */
    public read() {
        return this.changing ? this.mix() : this.current.read(this.line);
    }

    protected apply(read: FixedRead) {
        read.set(this.delay);
    }

    /**
     * Reads during a fade. Its own method, so `read` stays small enough for V8 to inline.
     */
    private mix() {
        const { line } = this;
        const gain = this.fade();
        const y = this.current.read(line);
        if (gain === 1) return y;
        const old = this.previous.read(line);
        return old + gain * (y - old);
    }
}

/**
 * A `GridRead` whose settings crossfade when they change.
 * @internal
 */
export class FadedGridRead extends Faded<GridRead> {
    private base = 0;
    private depth = 0;
    private depth2 = 0;

    /**
     * @param line The line it reads.
     * @param sampleRate The sample rate.
     * @param gridRate The rate of the grid.
     * @param offset Host samples taken off the delay (1 for a read before the line's write).
     * @param bandLimited Whether it reads band-limited (see `FixedRead`).
     */
    public constructor(
        line: DelayLine,
        sampleRate: number,
        gridRate: number,
        offset: number,
        bandLimited = false
    ) {
        const step = sampleRate / gridRate;
        super(
            line,
            sampleRate,
            new GridRead(step, offset, bandLimited),
            new GridRead(step, offset, bandLimited)
        );
    }

    /**
     * @param base The delay at position 0, in grid samples.
     * @param depth How far position 1 moves it.
     * @param depth2 How far the second position at 1 moves it.
     */
    public set(base: number, depth = 0, depth2 = 0) {
        if (
            base === this.base &&
            depth === this.depth &&
            depth2 === this.depth2 &&
            !this.line.empty
        ) {
            return;
        }
        this.store(base, depth, depth2);
        this.change();
    }

    /**
     * Takes new settings without a fade.
     * @param base The delay at position 0, in grid samples.
     * @param depth How far position 1 moves it.
     */
    public jump(base: number, depth = 0) {
        this.store(base, depth, 0);
        this.applyNow();
    }

    /**
     * Reads the line once per sample.
     * @param position The position on the depth.
     * @param position2 The position on the second depth.
     */
    public read(position = 0, position2 = 0) {
        return this.changing
            ? this.mix(position, position2)
            : this.current.read(this.line, position, position2);
    }

    protected apply(read: GridRead) {
        read.set(this.base, this.depth, this.depth2);
    }

    private store(base: number, depth: number, depth2: number) {
        this.base = base;
        this.depth = depth;
        this.depth2 = depth2;
    }

    /**
     * Reads during a fade. Its own method, so `read` stays small enough for V8 to inline.
     * @param position The position on the depth.
     * @param position2 The position on the second depth.
     */
    private mix(position: number, position2: number) {
        const { line } = this;
        const gain = this.fade();
        const y = this.current.read(line, position, position2);
        if (gain === 1) return y;
        const old = this.previous.read(line, position, position2);
        return old + gain * (y - old);
    }
}
