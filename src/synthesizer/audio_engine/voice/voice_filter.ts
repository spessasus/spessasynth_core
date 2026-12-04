import { absCentsToHz, cbAttenuationToGain } from "./unit_converter";

/**
 * Applies the voice filter:
 * The SF2 lowpass, or one of the SFe types (highpass, bandpass, peak, notch).
 * All are RBJ biquads.
 * A lot of the tricks here come from FluidSynth.
 * They are the real smart guys.
 * Shoutout to them!
 * Give their repo a star over at:
 * https://github.com/FluidSynth/fluidsynth
 */

// Latest test: 06-12-2025 for the 9600 cent cc74 change (XG accurate)
// Lowered from 0.1 to 0.03
// 08-11-2026: replaced the exponential smoothing with a step limit.
// Large jumps still take about as long, but small changes apply right away
export const FILTER_SMOOTHING_STEP = 300;

/*
 * Coefficient cache layout:
 * one entry per resonance and filter type (resonance * 8 + type),
 * 5 coefficients for each cent of cutoff, stored in chunks of 128 cents and allocated when needed.
 *
 * A dense typed array like this is much faster
 * to look up than a Map with an object per entry,
 * and only the regions that are actually used take up memory.
 */
const CHUNK_BITS = 7;
const CHUNK_MASK = (1 << CHUNK_BITS) - 1;
// The cache covers cutoffs [0, 16384) cents, anything outside is computed directly
const CACHE_MAX_CENTS = 16_384;
const CHUNKS_PER_RESONANCE = CACHE_MAX_CENTS >> CHUNK_BITS;

// Coefficient chunks for a single resonance value.
type CoefficientChunks = (Float64Array | undefined)[];

/**
 * Cached filter coefficients.
 * Key is resonanceCb * 8 + type, then cutoff cents.
 *
 * There is one cache per sample rate, shared by all synthesizers using that rate.
 */
export type FilterCoefficientCache = Map<number, CoefficientChunks>;

export class VoiceFilter {
    /**
     * Global coefficient caches, shared between all synthesizer instances.
     */
    private static readonly caches = new Map<number, FilterCoefficientCache>();
    /**
     * The largest change of the cutoff frequency (in cents) per rendering quantum.
     * This is per filter, as it depends on the sample rate.
     */
    public readonly smoothingStep: number;
    /**
     * Resonance in centibels.
     */
    public resonanceCb = 0;
    /**
     * The filter type, see the SFe `filterType` generator. 0 is the SF2 lowpass.
     */
    public type = 0;
    /**
     * Current cutoff frequency in absolute cents.
     */
    public currentInitialFc = 13_500;
    /**
     * Filter coefficient 1.
     */
    public a0 = 0;
    /**
     * Filter coefficient 2.
     */
    public a1 = 0;
    /**
     * Filter coefficient 3.
     */
    public a2 = 0;
    /**
     * Filter coefficient 4.
     */
    public a3 = 0;
    /**
     * Filter coefficient 5.
     */
    public a4 = 0;
    /**
     * Input history 1.
     */
    public x1 = 0;
    /**
     * Input history 2.
     */
    public x2 = 0;
    /**
     * Output history 1.
     */
    public y1 = 0;
    /**
     * Output history 2.
     */
    public y2 = 0;
    /**
     * For tracking the last cutoff frequency in the apply method, absolute cents.
     * Set to infinity to force recalculation.
     */
    public lastTargetCutoff = Infinity;
    /**
     * Used for tracking if the filter has been initialized.
     */
    public initialized = false;
    /**
     * Filter's sample rate in Hz.
     */
    private readonly sampleRate;
    /**
     * Maximum cutoff frequency in Hz.
     * This is used to prevent aliasing and ensure the filter operates within the valid frequency range.
     */
    private readonly maxCutoff: number;
    /**
     * The coefficient cache of this filter's synthesizer.
     */
    private readonly coefficientCache: FilterCoefficientCache;
    /**
     * The coefficient chunks for the resonance this filter last used.
     */
    private chunks: CoefficientChunks = [];
    /**
     * The resonance and type key that `chunks` belong to.
     */
    private chunksKey = Number.NaN;

    /**
     * Initializes a new instance of the filter.
     * @param sampleRate the sample rate of the audio engine in Hz.
     */
    public constructor(sampleRate: number) {
        this.sampleRate = sampleRate;
        this.maxCutoff = sampleRate * 0.45;
        this.smoothingStep = FILTER_SMOOTHING_STEP * (44_100 / sampleRate);
        this.coefficientCache = VoiceFilter.initCache(sampleRate);
    }

    /**
     * Gets the shared coefficient cache for a sample rate, creating it if needed.
     * @param sampleRate The sample rate in Hertz.
     */
    public static initCache(sampleRate: number): FilterCoefficientCache {
        let cache = this.caches.get(sampleRate);
        if (cache === undefined) {
            cache = new Map<number, CoefficientChunks>();
            this.caches.set(sampleRate, cache);
            // Precompute selected cutoffs for 0q (most common)
            const dummy = new VoiceFilter(sampleRate);
            dummy.resonanceCb = 0;
            // 8000 is roughly 830 Hz and 13,500 is max
            for (let i = 8000; i < 13_500; i++) {
                dummy.currentInitialFc = i;
                dummy.calculateCoefficients(i);
            }
        }
        return cache;
    }

    public init() {
        this.lastTargetCutoff = Infinity;
        this.resonanceCb = 0;
        this.type = 0;
        this.currentInitialFc = 13_500;
        this.a0 = 0;
        this.a1 = 0;
        this.a2 = 0;
        this.a3 = 0;
        this.a4 = 0;
        this.x1 = 0;
        this.x2 = 0;
        this.y1 = 0;
        this.y2 = 0;
        this.initialized = false;
    }

    /**
     * Calculates the filter coefficients based on the current resonance and cutoff frequency and caches them.
     * @param cutoffCents The cutoff frequency in cents.
     */
    public calculateCoefficients(cutoffCents: number) {
        cutoffCents = cutoffCents | 0; // Math.floor
        if (cutoffCents < 0 || cutoffCents >= CACHE_MAX_CENTS) {
            // Outside the cache range, compute directly
            this.computeCoefficients(cutoffCents);
            return;
        }

        // Resonance and type rarely change, so the chunk list is kept until they do
        // The resonance is an integer (Int16Array), so the key is unique
        const key = this.resonanceCb * 8 + this.type;
        if (this.chunksKey !== key) {
            let chunks = this.coefficientCache.get(key);
            if (chunks === undefined) {
                chunks = new Array<Float64Array | undefined>(
                    CHUNKS_PER_RESONANCE
                );
                this.coefficientCache.set(key, chunks);
            }
            this.chunks = chunks;
            this.chunksKey = key;
        }

        const chunkIndex = cutoffCents >> CHUNK_BITS;
        let chunk = this.chunks[chunkIndex];
        if (chunk === undefined) {
            // NaN marks coefficients that were not computed yet
            chunk = new Float64Array(5 << CHUNK_BITS).fill(Number.NaN);
            this.chunks[chunkIndex] = chunk;
        }

        const offset = (cutoffCents & CHUNK_MASK) * 5;
        if (Number.isNaN(chunk[offset])) {
            // Compute and cache the coefficients
            this.computeCoefficients(cutoffCents);
            chunk[offset] = this.a0;
            chunk[offset + 1] = this.a1;
            chunk[offset + 2] = this.a2;
            chunk[offset + 3] = this.a3;
            chunk[offset + 4] = this.a4;
            return;
        }
        this.a0 = chunk[offset];
        this.a1 = chunk[offset + 1];
        this.a2 = chunk[offset + 2];
        this.a3 = chunk[offset + 3];
        this.a4 = chunk[offset + 4];
    }

    /**
     * Calculates the filter coefficients based on the current resonance and cutoff frequency, without caching.
     * @param cutoffCents The cutoff frequency in cents, an integer.
     */
    private computeCoefficients(cutoffCents: number) {
        const qCb = this.resonanceCb;
        // Far below the audible range, the filter would turn its old output into a thump or a growing offset.
        // So the response stays at 1500 cents (20 Hz) and only its gain falls
        const gainBelow = Math.min(1, 2 ** ((cutoffCents - 1500) / 1200));
        let cutoffHz = absCentsToHz(Math.max(1500, cutoffCents));

        // Fix cutoff on low sample rates
        cutoffHz = Math.min(cutoffHz, this.maxCutoff);

        // The coefficient calculation code was originally ported from meltysynth by sinshu.
        // Turn resonance to Q, -30.1 cB (3.01 dB) so zero resonance gives Q = 0.707,
        // A Butterworth response with no peak (FluidSynth does the same in dB)
        // -1 because it's attenuation, and we don't want attenuation
        const resonanceGain = cbAttenuationToGain(-(qCb - 30.1));

        // The gain reduction of half the resonance is not part of the coefficients. It comes from initialFilterQ
        // Alone, so the voice applies it (SFe 4.0, section 7.1.1), and the response here is unscaled

        // Note: no sin or cos tables are used here as the coefficients are cached
        const w = (2 * Math.PI * cutoffHz) / this.sampleRate;
        const cosw = Math.cos(w);
        const alpha = Math.sin(w) / (2 * resonanceGain);

        let b0: number;
        let b1: number;
        let b2: number;
        switch (this.type) {
            default: {
                // SF2 lowpass, w^2 / D
                b1 = (1 - cosw) * gainBelow * gainBelow;
                b0 = b1 / 2;
                b2 = b0;
                break;
            }
            case 1: {
                // Highpass, s^2 / D
                b0 = (1 + cosw) / 2;
                b1 = -(1 + cosw);
                b2 = b0;
                break;
            }
            case 2: {
                // Bandpass with constant skirt gain, w * s / D peaks at Q
                b0 = (Math.sin(w) / 2) * gainBelow;
                b1 = 0;
                b2 = -b0;
                break;
            }
            case 3: {
                // Peak, (w^2 - s^2) / D is the lowpass minus the highpass: 2 * Q at the cutoff, 1 at both ends
                b0 = -cosw;
                b1 = 2;
                b2 = b0;
                break;
            }
            case 4: {
                // Notch, (w^2 + s^2) / D
                b0 = 1;
                b1 = -2 * cosw;
                b2 = 1;
                break;
            }
        }
        const a0 = 1 + alpha;
        const a1 = -2 * cosw;
        const a2 = 1 - alpha;

        this.a0 = b0 / a0;
        this.a1 = b1 / a0;
        this.a2 = b2 / a0;
        this.a3 = a1 / a0;
        this.a4 = a2 / a0;
    }
}
