/**
 * The parabolic sine of an LFO phase (the Sound Canvas LFO shape).
 * @param phase The phase, -1 to 1.
 * @internal
 */
export function parabolicSine(phase: number) {
    return 4 * phase * (1 - Math.abs(phase));
}

/**
 * Wraps an LFO phase moved by an offset back to -1..1.
 * @param phase The phase, -3 to 3.
 * @internal
 */
export function wrapPhase(phase: number) {
    return phase >= 1 ? phase - 2 : phase < -1 ? phase + 2 : phase;
}

/**
 * A raised cosine of an LFO phase: 0 at phase 0, 1 half a cycle later, like the triangle (`Math.abs(phase)`).
 * The cosine is a Taylor polynomial on the nearer quarter cycle, within 1e-8 of `Math.cos` (its remainder term) and
 * several times cheaper, as the choruses take it per tap and sample.
 * @param phase The phase, -1 to 1.
 * @internal
 */
export function raisedCosine(phase: number) {
    const a = Math.abs(phase);
    // Past a quarter cycle the cosine is minus the one of the rest of the half cycle
    const u = Math.PI * (a > 0.5 ? 1 - a : a);
    const x = u * u;
    const c =
        1 +
        x *
            (-1 / 2 +
                x *
                    (1 / 24 +
                        x *
                            (-1 / 720 +
                                x *
                                    (1 / 40_320 +
                                        x *
                                            (-1 / 3_628_800 +
                                                x / 479_001_600)))));
    return a > 0.5 ? 0.5 + 0.5 * c : 0.5 - 0.5 * c;
}

/**
 * A near sine bent from the triangle of an LFO phase (the Yamaha MU2000's shape): the cubic `(3 t - t^3) / 2` of
 * the triangle `t` (-1 to 1), 1.2 % third harmonic (its Fourier series). 0 at phase 0, 1 half a cycle later.
 * @param phase The phase, -1 to 1.
 * @internal
 */
export function bentTriangle(phase: number) {
    const t = 2 * Math.abs(phase) - 1;
    return 0.5 + 0.25 * t * (3 - t * t);
}

/**
 * An LFO phase: a ramp over -1 to 1 per cycle. The blocks take what they need from it (the triangle is its
 * absolute value).
 * @internal
 */
export class LFO {
    /**
     * The phase of this sample, -1 to 1.
     */
    public phase = 0;
    private readonly sampleRate;
    private increment = 0;

    public constructor(sampleRate: number) {
        this.sampleRate = sampleRate;
    }

    /**
     * @param hz The rate.
     */
    public setRate(hz: number) {
        this.increment = (2 * hz) / this.sampleRate;
    }

    public process() {
        let phase = this.phase + this.increment;
        if (phase >= 1) phase -= 2;
        this.phase = phase;
        return phase;
    }

    public clear() {
        this.phase = 0;
    }
}
