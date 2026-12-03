import { FLUSH, prewarp } from "./first_order_filter";

/**
 * A second order section as a topology preserving state variable filter (the trapezoidal SVF of Zavalishin and
 * Simper): two trapezoidal integrators make the poles, and the output mixes the input, the band pass and the low pass
 * into the zeros. Each design is an analog prototype taken to the host rate with the bilinear transform, each pole and
 * zero pair prewarped at its own frequency, so a design taken from a hardware's rate comes back exactly at that rate.
 *
 * Its states are the integrators' outputs, which stay at the level of the signal whatever the design. A design that
 * jumps while audio plays (an EQ band moved from 10 kHz to 100 Hz) starts the new poles from where the old ones left
 * off, and what the integrators hold dies away with them near the level of the signal, where the states of a direct
 * form come out through the new coefficients as a loud pop.
 *
 * The band pass holds about Q times the input at the center, and a peaking band or a band pass weighs it by the
 * damping k (1 / Q). So a new design scales the band pass state by the ratio of the dampings, and the damped band pass
 * carries on where it was: a Q drop does not let out what the narrow band held and a Q rise does not dip. A larger
 * state also drives the low pass, so where the output uses the low pass (a shelf, a resonant low pass) the state is
 * only scaled down, and after a Q rise the band builds up from where it is. `setMix` alone does not do this, for the
 * hardware filters that set their mix directly.
 *
 * The poles are a stable, damped pair with `d0 / d2 > 0` and `d1 / d2 > 0` (none at DC or at Nyquist), as every
 * design here has. Without damping the integrators hold whatever they take in and let it out at the next design.
 * @internal
 */
export class SVFSection {
    protected readonly sampleRate;
    /**
     * The coefficients of one step for the prewarped frequency g and the damping k: `1 / (1 + g (g + k))`, times g
     * and times g^2.
     */
    private a1 = 1;
    private a2 = 0;
    private a3 = 0;
    /**
     * The output mix of the input, the band pass and the low pass.
     */
    private m0 = 1;
    private m1 = 0;
    private m2 = 0;
    /**
     * The integrators' states.
     */
    private s1 = 0;
    private s2 = 0;
    /**
     * The damping of the last `setAnalog` design, 0 before the first.
     */
    private k = 0;

    public constructor(sampleRate: number) {
        this.sampleRate = sampleRate;
    }

    /**
     * Passes the signal through unchanged.
     */
    public setOff() {
        // The integrators keep running on the last poles, so a band that comes back on starts from its input
        this.m0 = 1;
        this.m1 = this.m2 = 0;
    }

    /**
     * Sets `H(s) = (n2 s^2 + n1 s + n0) / (d2 s^2 + d1 s + d0)` with `s` normalized to `2 fs` (prewarp the
     * frequencies with `prewarp`).
     */
    public setAnalog(
        n2: number,
        n1: number,
        n0: number,
        d2: number,
        d1: number,
        d0: number
    ) {
        // The poles are s^2 + k g s + g^2 over d2, and over them the input is that polynomial itself
        // Mixed with the band pass (g s over the poles) and the low pass (g^2 over them) it makes the zeros
        const g = Math.sqrt(d0 / d2);
        const k = d1 / (d2 * g);
        const m0 = n2 / d2;
        const m2 = n0 / d0 - m0;
        // The damped band pass carries on where it was (see the class), the states are 0 before the first design
        // Band passes, peaking bands and notches have m2 exactly 0, their output uses no low pass
        if (k > this.k || m2 === 0) this.s1 *= this.k / k;
        this.k = k;
        this.setMix(g, k, m0, n1 / (d2 * g) - m0 * k, m2);
    }

    /**
     * Takes the design another section was just set to, for a pair that shares one design (it is computed once).
     * It does not scale the band pass state as `setAnalog` does, so it is meant for designs set with `setMix`.
     * @param other The section to follow.
     */
    public follow(other: SVFSection) {
        this.a1 = other.a1;
        this.a2 = other.a2;
        this.a3 = other.a3;
        this.m0 = other.m0;
        this.m1 = other.m1;
        this.m2 = other.m2;
    }

    public process(x: number) {
        const { s1, s2 } = this;
        const v3 = x - s2;
        // The band pass and the low pass of this sample
        const v1 = this.a1 * s1 + this.a2 * v3;
        const v2 = s2 + this.a2 * s1 + this.a3 * v3;
        const next1 = 2 * v1 - s1;
        const next2 = 2 * v2 - s2;
        // A decaying state gets stuck among the subnormals, which are slow
        this.s1 = Math.abs(next1) < FLUSH ? 0 : next1;
        this.s2 = Math.abs(next2) < FLUSH ? 0 : next2;
        return this.m0 * x + this.m1 * v1 + this.m2 * v2;
    }

    public clear() {
        this.s1 = 0;
        this.s2 = 0;
    }

    /**
     * A peaking band. A cut is the exact inverse of the boost of the same size, so the Q belongs to the boost side.
     * @param frequency The center in Hz.
     * @param q The Q of the boost (on the prewarped axis).
     * @param gainDb The gain at the center in dB.
     */
    public setPeaking(frequency: number, q: number, gainDb: number) {
        const g = 10 ** (gainDb / 20);
        if (g >= 1) {
            this.setPoleZero(frequency, q, frequency, q / g);
        } else {
            this.setPoleZero(frequency, g * q, frequency, q);
        }
    }

    /**
     * `H(s) = (s^2 + s wz / qz + wz^2) / (s^2 + s wp / qp + wp^2)`, unity at Nyquist.
     * @param pole The frequency of the poles in Hz.
     * @param poleQ Their Q.
     * @param zero The frequency of the zeros in Hz.
     * @param zeroQ Their Q.
     */
    public setPoleZero(
        pole: number,
        poleQ: number,
        zero: number,
        zeroQ: number
    ) {
        const wp = this.prewarp(pole);
        // A peaking band has both at one frequency
        const wz = zero === pole ? wp : this.prewarp(zero);
        this.setAnalog(1, wz / zeroQ, wz * wz, 1, wp / poleQ, wp * wp);
    }

    /**
     * The prewarped analog frequency, normalized to `2 fs`.
     * @param frequency The frequency in Hz.
     */
    public prewarp(frequency: number) {
        return prewarp(frequency, this.sampleRate);
    }

    /**
     * Sets the poles and the output mix directly.
     * @param g The prewarped frequency of the poles (normalized to `2 fs`).
     * @param k Their damping, one over their Q.
     * @param m0 The gain of the input in the output.
     * @param m1 The gain of the band pass, `g s` over the poles.
     * @param m2 The gain of the low pass, `g^2` over the poles.
     */
    protected setMix(g: number, k: number, m0: number, m1: number, m2: number) {
        const a1 = 1 / (1 + g * (g + k));
        this.a1 = a1;
        this.a2 = g * a1;
        this.a3 = g * g * a1;
        this.m0 = m0;
        this.m1 = m1;
        this.m2 = m2;
    }
}
