/**
 * Recursive states under this are flushed to zero (-600 dB, far under any signal). A one-pole decay otherwise
 * ends on a subnormal fixed point, and subnormal arithmetic is many times slower.
 * @internal
 */
export const FLUSH = 1e-30;

/**
 * The prewarped analog frequency of a corner, normalized to `2 fs` (so the bilinear transform is
 * `s = (1 - z^-1) / (1 + z^-1)`). Corners above 0.49 fs are held there.
 * @param frequency The corner in Hz.
 * @param sampleRate The sample rate.
 * @internal
 */
export function prewarp(frequency: number, sampleRate: number) {
    return Math.tan(
        (Math.PI * Math.min(frequency, sampleRate * 0.49)) / sampleRate
    );
}

/**
 * The corner to design a bilinear filter with at the host rate so it keeps the analog prototype of the same filter
 * designed at a reference rate, where the design compresses it toward that rate's Nyquist. Exact at the reference rate.
 * @param frequency The corner at the reference rate in Hz.
 * @param sampleRate The host rate.
 * @param referenceRate The rate the hardware designs the filter at.
 * @internal
 */
export function prototypeCorner(
    frequency: number,
    sampleRate: number,
    referenceRate: number
) {
    const prototype =
        Math.tan((Math.PI * frequency) / referenceRate) *
        (referenceRate / sampleRate);
    return (Math.atan(prototype) * sampleRate) / Math.PI;
}

/**
 * The coefficient `a` of a first order all-pass `(z^-1 - a) / (1 - a z^-1)` at the host rate that delays low
 * frequencies by the same time as the all-pass of a reference rate with the `1 - a` given. A section delays low
 * frequencies by `1 / t` samples, `t = (1 - a) / (1 + a)`.
 * @param oneMinusA `1 - a` at the reference rate: 1 is one sample of delay, toward 0 the delay grows.
 * @param scale The reference rate over the host rate. A ratio like the `step` of `GridRead`, as a swept
 * all-pass needs this every sample.
 * @internal
 */
export function allpassCoefficient(oneMinusA: number, scale: number) {
    const t = (oneMinusA / (2 - oneMinusA)) * scale;
    return (1 - t) / (1 + t);
}

/**
 * A first order section, `y = b0 x + b1 x[n-1] + a1 y[n-1]`, designed with the bilinear transform.
 * Tone filters, shelves and DC blockers are all this section.
 * @internal
 */
export class FirstOrderFilter {
    private readonly sampleRate;
    private b0 = 1;
    private b1 = 0;
    private a1 = 0;
    private x1 = 0;
    private y1 = 0;

    public constructor(sampleRate: number) {
        this.sampleRate = sampleRate;
    }

    /**
     * Passes the signal through unchanged.
     */
    public setOff() {
        this.set(1, 0, 0);
    }

    /**
     * A low pass.
     * @param frequency The -3 dB corner in Hz.
     * @param gain The gain at DC.
     */
    public setLowPass(frequency: number, gain = 1) {
        const t = prewarp(frequency, this.sampleRate);
        const b = (gain * t) / (1 + t);
        this.set(b, b, (1 - t) / (1 + t));
    }

    /**
     * A high pass.
     * @param frequency The -3 dB corner in Hz.
     * @param gain The gain at Nyquist.
     */
    public setHighPass(frequency: number, gain = 1) {
        const t = prewarp(frequency, this.sampleRate);
        const b = gain / (1 + t);
        this.set(b, -b, (1 - t) / (1 + t));
    }

    /**
     * A hardware's one-pole low pass without a zero, `y = (1 - B) x + B y[n-1]` at its own rate, unity at DC and
     * -3 dB at the frequency (the Sound Canvas delays' HF damp). This is its inverse bilinear prototype (the pole
     * plus a zero at the reference rate's Nyquist) at the host rate, exact at the reference rate. A plain one-pole
     * at another rate would miss the hardware's flattening near its Nyquist (by up to 1.3 dB at 32 kHz).
     * @param frequency The -3 dB corner in Hz, above 0 and up to the reference rate's Nyquist. At 0 Hz the pole is 1
     * and the filter holds its last output.
     * @param referenceRate The rate the hardware runs the filter at.
     */
    public setDamp(frequency: number, referenceRate: number) {
        const k = 2 - Math.cos((2 * Math.PI * frequency) / referenceRate);
        this.setDampPole(k - Math.sqrt(k * k - 1), referenceRate);
    }

    /**
     * The same low pass as `setDamp`, set by its pole. The GS system effects store the pole itself (the PRE-LPF is
     * value / 8, the reverb damping one of three fixed poles), so there is no corner in Hz to convert from.
     * @param pole B of `y = (1 - B) x + B y[n-1]` at the reference rate.
     * @param referenceRate The rate the hardware runs the filter at.
     */
    public setDampPole(pole: number, referenceRate: number) {
        // Normalized to twice the reference rate the prototype is (1 - B)(1 + s) / ((1 - B) + (1 + B) s)
        const scale = referenceRate / this.sampleRate;
        const gain = (1 - pole) / (1 + pole);
        this.setAnalog(gain, scale, gain * scale);
    }

    /**
     * A plain gain.
     * @param gain The gain.
     */
    public setGain(gain: number) {
        this.set(gain, 0, 0);
    }

    /**
     * A low shelf. One corner stays at the given frequency, the gain moves the other one: a boost puts the pole
     * at `frequency / gain`, a cut puts the zero at `frequency * gain`, so a cut is the exact inverse of a boost.
     * @param frequency The fixed corner in Hz.
     * @param gainDb The gain below the corner in dB.
     */
    public setLowShelf(frequency: number, gainDb: number) {
        const w = prewarp(frequency, this.sampleRate);
        const g = 10 ** (gainDb / 20);
        if (g >= 1) {
            this.setAnalog(1, w, w / g);
        } else {
            this.setAnalog(1, w * g, w);
        }
    }

    /**
     * A high shelf, the mirror image of the low shelf: a boost puts the pole at `frequency * gain`, a cut puts the
     * zero at `frequency / gain`.
     * @param frequency The fixed corner in Hz.
     * @param gainDb The gain above the corner in dB.
     */
    public setHighShelf(frequency: number, gainDb: number) {
        const w = prewarp(frequency, this.sampleRate);
        const g = 10 ** (gainDb / 20);
        if (g >= 1) {
            this.setAnalog(g, w, w * g);
        } else {
            this.setAnalog(g, w / g, w);
        }
    }

    /**
     * A low shelf whose frequency is the corner at the edge of its band (the Yamaha convention): a boost keeps the
     * pole there and moves the zero up to `frequency * gain`, a cut keeps the zero there and moves the pole up to
     * `frequency / gain`, so a cut is the exact inverse of a boost.
     * @param frequency The corner at the edge of the boosted or cut band, in Hz.
     * @param gainDb The gain below the corner in dB.
     */
    public setLowShelfPlateau(frequency: number, gainDb: number) {
        const w = prewarp(frequency, this.sampleRate);
        const g = 10 ** (gainDb / 20);
        if (g >= 1) {
            this.setAnalog(1, w * g, w);
        } else {
            this.setAnalog(1, w, w / g);
        }
    }

    /**
     * A high shelf whose frequency is the corner at the edge of its band, the mirror image of
     * `setLowShelfPlateau`: the other corner moves down to `frequency / gain` for a boost and `frequency * gain`
     * for a cut.
     * @param frequency The corner at the edge of the boosted or cut band, in Hz.
     * @param gainDb The gain above the corner in dB.
     */
    public setHighShelfPlateau(frequency: number, gainDb: number) {
        const w = prewarp(frequency, this.sampleRate);
        const g = 10 ** (gainDb / 20);
        if (g >= 1) {
            this.setAnalog(g, w / g, w);
        } else {
            this.setAnalog(g, w, w * g);
        }
    }

    /**
     * A general section `H(s) = k (s + zero) / (s + pole)`, for the presets that are neither shelves nor plain
     * passes. Both corners are prewarped, a negative zero is a zero in the right half plane.
     * @param zero The zero in Hz.
     * @param pole The pole in Hz.
     * @param k The gain at Nyquist.
     */
    public setPoleZero(zero: number, pole: number, k: number) {
        this.setAnalog(
            k,
            prewarp(zero, this.sampleRate),
            prewarp(pole, this.sampleRate)
        );
    }

    public process(x: number) {
        let y = this.b0 * x + this.b1 * this.x1 + this.a1 * this.y1;
        // A decaying state gets stuck among the subnormals, which are slow
        if (Math.abs(y) < FLUSH) y = 0;
        this.x1 = x;
        this.y1 = y;
        return y;
    }

    public clear() {
        this.x1 = 0;
        this.y1 = 0;
    }

    /**
     * Sets `H(s) = k (s + zero) / (s + pole)`, with frequencies normalized to `2 fs` (see `prewarp`).
     * @param k The gain at Nyquist.
     * @param zero The zero.
     * @param pole The pole.
     */
    private setAnalog(k: number, zero: number, pole: number) {
        this.set(
            (k * (1 + zero)) / (1 + pole),
            (k * (zero - 1)) / (1 + pole),
            (1 - pole) / (1 + pole)
        );
    }

    private set(b0: number, b1: number, a1: number) {
        this.b0 = b0;
        this.b1 = b1;
        this.a1 = a1;
    }
}
