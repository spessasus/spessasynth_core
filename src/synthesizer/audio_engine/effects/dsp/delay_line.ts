import { kaiser } from "./kaiser";

/**
 * The band-limited read: a Kaiser windowed sinc of 16 taps (beta 8), 7 of them newer than the delay.
 * Within 1.1e-4 of an exact fractional delay up to 0.28 fs (12.5 kHz at 44.1 kHz).
 */
const SINC_TAPS = 16;
/**
 * The samples of the band-limited read newer than its delay. A shorter delay falls back to the Lagrange read.
 * @internal
 */
export const SINC_NEWER = 7;
const SINC_PHASES = 1024;

/**
 * The bits of `DelayLine.written`. It starts over after 2^30 samples (6.2 hours at 48 kHz) and so stays a small
 * integer, which V8 handles fastest. Every line's size is a smaller power of two, so its reads do not notice.
 * @internal
 */
export const WRITTEN_MASK = 2 ** 30 - 1;

/**
 * One row of taps per fraction (0 to 1 in `SINC_PHASES` steps), each row normalized to unity at DC.
 */
const SINC_TABLE = new Float32Array((SINC_PHASES + 1) * SINC_TAPS);
for (let phase = 0; phase <= SINC_PHASES; phase++) {
    const row = phase * SINC_TAPS;
    let sum = 0;
    for (let k = 0; k < SINC_TAPS; k++) {
        const t = k - SINC_NEWER - phase / SINC_PHASES;
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        const v = sinc * kaiser(t / (SINC_TAPS / 2), 8);
        SINC_TABLE[row + k] = v;
        sum += v;
    }
    for (let k = 0; k < SINC_TAPS; k++) SINC_TABLE[row + k] /= sum;
}

/**
 * The row of the band-limited read for a fraction of a sample (`DelayLine.readSincRow`).
 * @param fraction The fraction, 0 to 1.
 * @internal
 */
export function sincRow(fraction: number) {
    return Math.round(fraction * SINC_PHASES) * SINC_TAPS;
}

/**
 * A delay line in samples. Write one sample, then read any delay up to the length it was made with.
 * A delay of 0 reads the sample just written.
 * @internal
 */
export class DelayLine {
    /**
     * The samples (a power of two). Long lines are a view of the shared `DelayMemory`, which may move them.
     */
    public buffer;
    /**
     * The count of the samples written, which also tells a read that it missed one. `clear` skips one, so every read
     * sees it.
     */
    public written = 0;
    /**
     * `written` at the last `clear`.
     */
    private cleared = 0;
    private readonly mask;

    /**
     * @param maxDelay The longest delay that will be read, in samples.
     * @param buffer The memory to use (`sizeFor(maxDelay)` samples), its own if missing.
     */
    public constructor(maxDelay: number, buffer?: Float32Array) {
        this.buffer = buffer ?? new Float32Array(DelayLine.sizeFor(maxDelay));
        this.mask = this.buffer.length - 1;
    }

    /**
     * The buffer size a line needs for a delay, with room for the band-limited read's older taps.
     * @param maxDelay The longest delay that will be read, in samples.
     */
    public static sizeFor(maxDelay: number) {
        let size = 2;
        while (size < maxDelay + SINC_TAPS - SINC_NEWER + 2) size *= 2;
        return size;
    }

    /**
     * Whether nothing was written since the line was made or cleared, so a new delay cannot click.
     */
    public get empty() {
        return this.written === this.cleared;
    }

    public write(x: number) {
        this.written = (this.written + 1) & WRITTEN_MASK;
        this.buffer[this.written & this.mask] = x;
    }

    /**
     * @param delay The delay in whole samples.
     */
    public read(delay: number) {
        return this.buffer[(this.written - delay) & this.mask];
    }

    /**
     * Reads between two samples, linearly interpolated.
     * @param delay The delay in samples.
     */
    public readLinear(delay: number) {
        const whole = Math.floor(delay);
        const a = this.buffer[(this.written - whole) & this.mask];
        const b = this.buffer[(this.written - whole - 1) & this.mask];
        return a + (b - a) * (delay - whole);
    }

    /**
     * Reads between samples through the band-limited interpolator (whole delays read directly).
     * Delays shorter than its newer taps fall back to the Lagrange read.
     * @param delay The delay in samples.
     */
    public readSinc(delay: number) {
        const whole = Math.floor(delay);
        const fraction = delay - whole;
        if (fraction === 0)
            return this.buffer[(this.written - whole) & this.mask];
        if (whole < SINC_NEWER) return this.readLagrange(delay);
        return this.readSincRow(whole - SINC_NEWER, sincRow(fraction));
    }

    /**
     * The band-limited read of a fixed delay that is not whole samples.
     * @param newest The newest of its samples, in samples back from the newest sample (the whole delay minus
     * `SINC_NEWER`, at least 0).
     * @param row The row of its fraction.
     */
    public readSincRow(newest: number, row: number) {
        const start = this.written - newest;
        let y = 0;
        for (let k = 0; k < SINC_TAPS; k++) {
            y += SINC_TABLE[row + k] * this.buffer[(start - k) & this.mask];
        }
        return y;
    }

    /**
     * Reads between samples through a 4-point Lagrange interpolator, which needs no newer samples (the short delays
     * inside a loop). Its points start at the newest sample at the earliest, so very short delays use more of the older
     * samples. Whole delays read directly. A negative delay reads the newest sample: extrapolating past it made the 3D
     * loops unstable below 22.05 kHz.
     * @param delay The delay in samples.
     */
    public readLagrange(delay: number) {
        if (delay <= 0) return this.buffer[this.written & this.mask];
        const whole = Math.floor(delay);
        const m = delay - whole;
        if (m === 0) return this.buffer[(this.written - whole) & this.mask];
        // The points sit at whole - 1 to whole + 2, moved back until the first one is the newest sample
        const first = Math.max(0, whole - 1);
        const t = delay - first;
        const p = this.written - first;
        const x0 = this.buffer[p & this.mask];
        const x1 = this.buffer[(p - 1) & this.mask];
        const x2 = this.buffer[(p - 2) & this.mask];
        const x3 = this.buffer[(p - 3) & this.mask];
        return (
            (-x0 * (t - 1) * (t - 2) * (t - 3)) / 6 +
            (x1 * t * (t - 2) * (t - 3)) / 2 -
            (x2 * t * (t - 1) * (t - 3)) / 2 +
            (x3 * t * (t - 1) * (t - 2)) / 6
        );
    }

    public clear() {
        this.buffer.fill(0);
        this.written = (this.written + 2) & WRITTEN_MASK;
        this.cleared = this.written;
    }
}
