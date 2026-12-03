import { SVFSection } from "./svf_section";

/**
 * The pole limit of `ChamberlinBandPass` below the reference rate, as half the bilinear angle at the host rate:
 * poles under the knee (0.19 of the host rate) keep their frequency, the ones above it bend smoothly toward the limit
 * (0.49 of it). The smooth bend keeps a wide band at the top near its level at low frequencies, which a hard clamp at
 * the limit would drop by up to 24 dB. Both values are fitted at 22.05 kHz to the filter at 44.1 kHz.
 */
const POLE_KNEE = 0.6;
const POLE_RANGE = 0.49 * Math.PI - POLE_KNEE;

/**
 * A hardware's Chamberlin state variable filter (the Sound Canvas amp simulators run theirs at 32 kHz), which near
 * a quarter of its rate rolls off far less than its nominal analog shape. This is that filter turned back into its
 * analog prototype (the inverse bilinear transform) and designed again at the host rate, so it sounds the same at
 * any rate and is exact at the reference rate.
 *
 * The prototype exists while the hardware's filter is stable, `k^2 + 2 k / q < 4` with
 * `k = 2 sin(pi frequency / referenceRate)`: every corner under a sixth of the reference rate with a q above 2/3, for
 * example. Outside that range the design is NaN. The callers' fixed settings stay inside it.
 * @internal
 */
export class StateVariableFilter extends SVFSection {
    private readonly referenceRate;

    /**
     * @param sampleRate The sample rate.
     * @param referenceRate The rate the hardware runs the filter at.
     */
    public constructor(sampleRate: number, referenceRate: number) {
        super(sampleRate);
        this.referenceRate = referenceRate;
    }

    /**
     * @param frequency The corner in Hz.
     * @param q The resonance.
     */
    public setHighPass(frequency: number, q: number) {
        const { w, resonance, s2 } = this.prototype(frequency, q);
        // The Chamberlin high pass is (1 - z^-1)^2 over its poles, 4 s^2 on the analog side
        this.setAnalog(4 / s2, 0, 0, 1, w / resonance, w * w);
    }

    /**
     * @param frequency The corner in Hz.
     * @param q The resonance.
     */
    public setLowPass(frequency: number, q: number) {
        const { w, resonance } = this.prototype(frequency, q);
        // The Chamberlin low pass is k^2 z^-1 over its poles: unity at DC and a real zero pair
        // It sits at +-1 on the analog side (a quarter of the reference rate on the prewarped axis)
        // It moves with the rate by frequency like the poles, which the GS amp simulators are checked with
        // The real zero of `ChamberlinBandPass` scales with the rate instead, see there
        const zero = this.prewarp(this.referenceRate / 4);
        this.setAnalog(
            -(w * w) / (zero * zero),
            0,
            w * w,
            1,
            w / resonance,
            w * w
        );
    }

    /**
     * The poles of the Chamberlin filter at the reference rate on the analog side, moved to the host rate's
     * prewarped axis.
     * @param frequency The corner in Hz.
     * @param q The resonance.
     */
    private prototype(frequency: number, q: number) {
        const k = 2 * Math.sin((Math.PI * frequency) / this.referenceRate);
        const dk = k / q;
        // At the reference rate the denominator is s2 s^2 + 2 dk s + k^2
        const s2 = 4 - 2 * dk - k * k;
        const wReference = k / Math.sqrt(s2);
        return {
            w: this.prewarp(
                (this.referenceRate / Math.PI) * Math.atan(wReference)
            ),
            resonance: (k * Math.sqrt(s2)) / (2 * dk),
            s2
        };
    }
}

/**
 * A hardware's Chamberlin band pass swept every sample (the MU2000's auto wah runs one at 44.1 kHz),
 * `B += F (x - L - q B)`, `L += F B`, read at `B`. Its transfer function is `F (1 - z^-1)` over its poles, a peak
 * gain of `1 / q` while `F` is small. Toward the top of its range the Chamberlin form warps: with a low resonance
 * the poles move up and widen (F = 1 and q = 1 put them at a quarter of the reference rate with a Q of 0.5) and the
 * band pass keeps +6 dB at the reference rate's Nyquist.
 *
 * Here that filter is turned into its analog prototype (the inverse bilinear transform: the poles, a zero at DC and a
 * real zero at a quarter of the reference rate on the prewarped axis) and run at the host rate as an `SVFSection`,
 * which takes the per sample sweep well. It is exact at the reference rate. At other rates the poles keep their
 * frequencies, and the real zero scales with the rate like the one sample of delay it comes from. That keeps its low
 * frequency behavior and so the band's upper skirt at the hardware's level at any rate (a zero kept at its frequency,
 * as `StateVariableFilter` keeps its low pass zeros, puts the skirt 1.6 dB high at 96 kHz). Below the reference rate
 * the top of the range (poles up to a quarter of the reference rate) does not fit under the host's Nyquist, so the
 * poles are moved down toward 0.49 of the host rate above a knee at 0.19 of it (`POLE_KNEE`). A wide band at the very
 * top then loses some level at low frequencies.
 * @internal
 */
export class ChamberlinBandPass extends SVFSection {
    /**
     * The reference rate over the host rate, which is also the real zero on the host's prewarped axis (1 at the
     * reference rate).
     */
    private readonly scale;

    /**
     * @param sampleRate The sample rate.
     * @param referenceRate The rate the hardware runs the filter at.
     */
    public constructor(sampleRate: number, referenceRate: number) {
        super(sampleRate);
        this.scale = referenceRate / sampleRate;
    }

    /**
     * @param f The Chamberlin frequency coefficient F at the reference rate (0-1).
     * @param q Its damping `q`, one over the resonance. The prototype exists while `F^2 + 2 F q < 4`, the hardware's
     * stable range (any q up to 1.5 at F = 1), outside it the design is NaN.
     */
    public set(f: number, q: number) {
        // At the reference rate on the analog side the poles are s2 s^2 + 2 F q s + F^2, the zeros 2 F s (1 + s)
        const s2 = 4 - 2 * f * q - f * f;
        const root = Math.sqrt(s2);
        let g = f / root;
        if (this.scale !== 1) {
            let angle = Math.atan(g) * this.scale;
            if (this.scale > 1 && angle > POLE_KNEE) {
                angle =
                    POLE_KNEE +
                    POLE_RANGE * Math.tanh((angle - POLE_KNEE) / POLE_RANGE);
            }
            g = Math.tan(angle);
        }
        const k = (2 * q) / root;
        // The zeros 2 / sqrt(s2) (s / w)(1 + s) keep their shape in the host's units, as the high and band pass outputs
        const bandPass = 2 / root;
        const highPass = (bandPass * g) / this.scale;
        // The high pass is the input less k times the band pass and the low pass
        this.setMix(g, k, highPass, bandPass - highPass * k, -highPass);
    }
}
