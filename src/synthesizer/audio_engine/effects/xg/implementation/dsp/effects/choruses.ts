import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import {
    bentTriangle,
    LFO,
    raisedCosine,
    wrapPhase
} from "../../../../dsp/lfo";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";
import { ModulatedLine } from "../blocks/modulated_line";
import {
    chorusFeedback,
    chorusSweep,
    feedbackGain,
    flangerSweep,
    LFO_START,
    lfoFrequency,
    LONGEST_OFFSET,
    MODULATION_TAP_LEVEL,
    offsetSamples,
    phaseLead
} from "../conversion";

type Ranges = Readonly<Record<number, readonly [number, number]>>;

/**
 * How much later the celestes' tap C sits than A and B, in 44.1 kHz samples (MU2000 measurement, the S-YXG50 has the
 * same).
 */
const CELESTE_C_LATE = 64;

/**
 * The gain of a CHORUS 3 tap against its line (+0.40 dB, MU2000 measurement).
 */
const CHORUS_3_TAP_LEVEL = 1.0467;

/**
 * The gain of a celeste tap against its line (-1.16 dB, MU2000 measurement).
 */
const CELESTE_TAP_LEVEL = 0.875;

/**
 * The longest read of any chorus program in 44.1 kHz samples: the 1-sample base, the 50 ms offset, the widest
 * chorus sweep and the celeste's tap C after it. CHORUS 3's triangle sweeps one sample more than the chorus sweep at
 * depth 127 (1025 samples), which fits in the 64 samples added for tap C.
 */
const LONGEST_READ = 1 + LONGEST_OFFSET + chorusSweep(127) + CELESTE_C_LATE;

/**
 * The ranges of the choruses and celestes: feedback, Dry/Wet, the input EQ with its mid band and the input mode.
 */
const CHORUS_RANGES: Ranges = {
    2: [1, 127],
    9: [1, 127],
    ...inputEQRanges(5, 10),
    14: [0, 1]
};

/**
 * The base of the chorus programs (choruses, flangers, CHORUS 3, celestes): the input EQ (parameters 6-9 and the
 * mid band 11-13, on the dry path too), the equal power Dry/Wet, the LFO and a line per side. In the mono input mode
 * the average of both inputs feeds the left line, which every tap reads. In the stereo mode each input feeds its own
 * line. Every read sits 1 sample of 44.1 kHz after the offset (parameter 4, table #2) and sweeps away from it (MU2000
 * measurement). The MU2000's chorus block has no mid band, its variation and insertion blocks apply it.
 */
abstract class XGChorusBase extends XGEffect {
    protected readonly ranges: Ranges = CHORUS_RANGES;
    protected readonly mixLaw = XGMixLaws.equalPower;
    protected readonly eq;
    protected readonly lfo;
    protected readonly left;
    protected readonly right;
    /**
     * Whether each input feeds its own line (the stereo input mode, or a type without the mode).
     */
    protected stereo = false;
    /**
     * The gain of the taps that feed back into the lines.
     */
    protected feedback = 0;
    /**
     * 1 in the chorus block, whose chorus, flanger and celeste programs read the right side's own tap a 44.1 kHz sample
     * later, 0 in the variation and insertion blocks. CHORUS 3 does not use it (it moves its left sine tap instead).
     */
    protected readonly chorusBlockLate;
    /**
     * Whether parameter 15 picks the input mode (mono or stereo). Without it the type is always stereo.
     */
    private readonly hasInputMode;

    /**
     * @param sampleRate The host rate, in Hertz.
     * @param memory The block's shared delay memory.
     * @param block The block the type runs in.
     * @param leftTaps The taps of the left line.
     * @param rightTaps The taps of the right line.
     * @param hasInputMode Whether parameter 15 picks the input mode.
     */
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock,
        leftTaps: number,
        rightTaps: number,
        hasInputMode: boolean
    ) {
        super(sampleRate, memory, block);
        this.hasInputMode = hasInputMode;
        this.chorusBlockLate = this.variation ? 0 : 1;
        // The chorus block has no mid band: it drops writes to parameters 10-16 and the defaults' band does not act
        this.eq = new InputEQ(sampleRate, 5, this.variation ? 10 : undefined);
        this.lfo = new LFO(sampleRate);
        // The taps feed back strongly (the flangers' combs) or add up (the celestes), so they read band-limited
        // The chorus law's milder feedback needs it too: through the all-pass read its echoes drift by up to 0.08 ms
        this.left = new ModulatedLine(
            sampleRate,
            memory,
            leftTaps,
            LONGEST_READ,
            true
        );
        this.right = new ModulatedLine(
            sampleRate,
            memory,
            rightTaps,
            LONGEST_READ,
            true
        );
    }

    public clear() {
        this.eq.clear();
        this.left.clear();
        this.right.clear();
        this.lfo.phase = LFO_START;
    }

    protected update() {
        const p = this.parameters;
        this.eq.set(p);
        this.lfo.setRate(lfoFrequency(p[0]));
        const stereo = !this.hasInputMode || p[14] === 1;
        // The right line starts from silence when the mode turns stereo
        if (stereo && !this.stereo) this.right.clear();
        this.stereo = stereo;
        this.updateTaps(1 + offsetSamples(p[3]));
    }

    /**
     * Places the taps and sets the feedback.
     * @param base The delay where the sweeps start, in 44.1 kHz samples.
     */
    protected abstract updateTaps(base: number): void;
}

/**
 * What sets a chorus or a flanger apart in the chorus program.
 */
interface ChorusLaw {
    ranges: Ranges;
    /**
     * The sweep in 44.1 kHz samples of the LFO depth parameter.
     */
    sweep: (value: number) => number;
    /**
     * The feedback gain of the feedback level parameter.
     */
    feedback: (value: number) => number;
    /**
     * The gain of a tap against the line.
     */
    level: number;
    /**
     * Whether parameter 15 picks the input mode. Without it the type is always stereo.
     */
    hasInputMode: boolean;
    /**
     * Whether parameter 14 sets the right tap's lead (the LFO phase difference). Without it the lead is half a cycle.
     */
    phaseDifference: boolean;
}

/**
 * The chorus law: sweeps up to 23.2 ms, feedback up to 0.72, the right tap half a cycle from the left, the input
 * mode from parameter 15. A tap is 3 dB above the line (+3 dB against THRU, the type that passes its input
 * unchanged, for a centered source).
 */
const CHORUS_LAW: ChorusLaw = {
    ranges: CHORUS_RANGES,
    sweep: chorusSweep,
    feedback: chorusFeedback,
    level: MODULATION_TAP_LEVEL,
    hasInputMode: true,
    phaseDifference: false
};

/**
 * The flanger law: sweeps up to 11.6 ms, feedback up to 0.96, the right tap's lead from parameter 14 (3 degrees per
 * step), always stereo (the MU2000 has no input mode on its flangers, GM FLANGER included). The offset reaches
 * 50 ms (the S-YXG50 stops at 6.3 ms). A tap is at the line's level (MU2000 measurement).
 */
const FLANGER_LAW: ChorusLaw = {
    ranges: {
        2: [1, 127],
        9: [1, 127],
        ...inputEQRanges(5, 10),
        13: [4, 124]
    },
    sweep: flangerSweep,
    feedback: feedbackGain,
    level: 1,
    hasInputMode: false,
    phaseDifference: true
};

/**
 * The chorus and flanger program: one tap per side on a triangle sweep (a constant detune that flips each half
 * cycle), the right one at another point of the LFO cycle. The feedback comes from the left tap (and in the stereo
 * mode the right line from the right tap). The type's law (`CHORUS_LAW` or `FLANGER_LAW`) sets the rest.
 */
abstract class XGChorusProgram extends XGChorusBase {
    protected readonly ranges;
    private readonly law;
    /**
     * How far the right tap leads the left in LFO phase units (2 per cycle, so 1 is half a cycle).
     */
    private rightLead = 1;

    /**
     * @param sampleRate The host rate, in Hertz.
     * @param memory The block's shared delay memory.
     * @param block The block the type runs in.
     * @param law The chorus or the flanger law.
     */
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock,
        law: ChorusLaw
    ) {
        // The left line has a second tap for the right side in the mono mode
        super(sampleRate, memory, block, 2, 1, law.hasInputMode);
        this.law = law;
        this.ranges = law.ranges;
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, lfo, dry, feedback, rightLead } = this;
        const { stereo } = this;
        const wet = this.wet * this.law.level;
        const readsL = left.output;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const phase = lfo.process();
            const leftSweep = Math.abs(phase);
            const rightSweep = Math.abs(wrapPhase(phase + rightLead));
            let tapL: number;
            let tapR: number;
            if (stereo) {
                left.position[0] = leftSweep;
                right.position[0] = rightSweep;
                left.read(1);
                right.read(1);
                tapL = readsL[0];
                tapR = right.output[0];
                left.write(l + feedback * tapL);
                right.write(r + feedback * tapR);
            } else {
                left.position[0] = leftSweep;
                left.position[1] = rightSweep;
                left.read(2);
                tapL = readsL[0];
                tapR = readsL[1];
                left.write(0.5 * (l + r) + feedback * tapL);
            }
            outputLeft[i] = l * dry + tapL * wet;
            outputRight[i] = r * dry + tapR * wet;
        }
    }

    protected updateTaps(base: number) {
        const p = this.parameters;
        const { law } = this;
        const sweep = law.sweep(p[1]);
        this.left.setTap(0, base, sweep);
        this.left.setTap(1, base + this.chorusBlockLate, sweep);
        this.right.setTap(0, base + this.chorusBlockLate, sweep);
        this.feedback = law.feedback(p[2]);
        this.rightLead = law.phaseDifference ? phaseLead(p[13]) : 1;
    }
}

/**
 * CHORUS 1 (`41 00`).
 * Parameters: 1 LFO frequency, 2 LFO depth, 3 feedback level, 4 delay offset, 6-9 input EQ (low and high shelf),
 * 10 Dry/Wet, 11-13 EQ mid frequency, gain and width, 15 input mode (mono, stereo).
 * @internal
 */
export class XGChorus1 extends XGChorusProgram {
    protected readonly defaults = [
        6, 54, 77, 106, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * CHORUS 2 (`41 01`), parameters as CHORUS 1.
 * @internal
 */
export class XGChorus2 extends XGChorusProgram {
    protected readonly defaults = [
        8, 63, 64, 30, 0, 28, 62, 42, 58, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * CHORUS 4 (`41 08`), parameters as CHORUS 1, stereo by default.
 * @internal
 */
export class XGChorus4 extends XGChorusProgram {
    protected readonly defaults = [
        9, 32, 69, 104, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 1, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * GM CHORUS 1 (`41 03`, chorus block only), parameters as CHORUS 1.
 * @internal
 */
export class XGGMChorus1 extends XGChorusProgram {
    protected readonly defaults = [
        9, 10, 64, 109, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * GM CHORUS 2 (`41 04`, chorus block only), parameters as CHORUS 1.
 * @internal
 */
export class XGGMChorus2 extends XGChorusProgram {
    protected readonly defaults = [
        26, 34, 67, 105, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * GM CHORUS 3 (`41 05`, chorus block only), parameters as CHORUS 1.
 * @internal
 */
export class XGGMChorus3 extends XGChorusProgram {
    protected readonly defaults = [
        9, 34, 69, 105, 0, 28, 64, 46, 66, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * GM CHORUS 4 (`41 06`, chorus block only), parameters as CHORUS 1.
 * @internal
 */
export class XGGMChorus4 extends XGChorusProgram {
    protected readonly defaults = [
        26, 29, 75, 102, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * FB CHORUS (`41 07`, chorus block only), parameters as CHORUS 1.
 * @internal
 */
export class XGFBChorus extends XGChorusProgram {
    protected readonly defaults = [
        6, 43, 107, 111, 0, 28, 64, 46, 64, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, CHORUS_LAW);
        this.reset();
    }
}

/**
 * FLANGER 1 (`43 00`).
 * Parameters: 1 LFO frequency, 2 LFO depth, 3 feedback level, 4 delay offset, 6-9 input EQ (low and high shelf),
 * 10 Dry/Wet, 11-13 EQ mid frequency, gain and width, 14 LFO phase difference.
 * @internal
 */
export class XGFlanger1 extends XGChorusProgram {
    protected readonly defaults = [
        14, 14, 104, 2, 0, 28, 64, 46, 64, 96, 40, 64, 10, 4, 1, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, FLANGER_LAW);
        this.reset();
    }
}

/**
 * FLANGER 2 (`43 01`), parameters as FLANGER 1.
 * @internal
 */
export class XGFlanger2 extends XGChorusProgram {
    protected readonly defaults = [
        32, 17, 26, 2, 0, 28, 64, 46, 60, 96, 40, 64, 10, 4, 1, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, FLANGER_LAW);
        this.reset();
    }
}

/**
 * FLANGER 3 (`43 08`), parameters as FLANGER 1.
 * @internal
 */
export class XGFlanger3 extends XGChorusProgram {
    protected readonly defaults = [
        4, 109, 109, 2, 0, 28, 64, 46, 64, 127, 40, 64, 10, 4, 1, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, FLANGER_LAW);
        this.reset();
    }
}

/**
 * GM FLANGER (`43 07`, chorus block only), parameters as FLANGER 1. Stereo like the other flangers on the MU2000
 * (the S-YXG50 sums it to mono).
 * @internal
 */
export class XGGMFlanger extends XGChorusProgram {
    protected readonly defaults = [
        3, 21, 120, 1, 0, 28, 64, 46, 64, 96, 40, 64, 10, 4, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, FLANGER_LAW);
        this.reset();
    }
}

/**
 * CHORUS 3 (`41 02`): on the MU2000 two taps per side, unlike the S-YXG50's one. Each side has a triangle tap and a
 * sine tap half a cycle from it. The sine sweeps about 0.64 of the triangle's sweep around its middle, the triangle
 * adds a margin of whole samples on both ends (both fitted to the MU2000 per depth value, 122 of 127 values exact and
 * the rest a sample off, the triangle's sweep within a sample of the chorus law). In the variation and insertion
 * blocks the left sine sits one sample earlier than the right one, in the chorus block they sit together. The left
 * pair runs a third of a cycle after the LFO start, the right pair a third before. The feedback takes both taps of a
 * side at half the flangers' law each, the left pair into the left (or mono) line, the right pair into the right
 * line. Each tap is 0.4 dB above the line (`CHORUS_3_TAP_LEVEL`). The tap layout and the feedback are MU2000
 * measurements.
 * Parameters as CHORUS 1.
 * @internal
 */
export class XGChorus3 extends XGChorusBase {
    protected readonly defaults = [
        4, 44, 64, 110, 0, 28, 64, 46, 66, 64, 46, 64, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        // Mono: left triangle, left sine, right triangle, right sine on the left line
        super(sampleRate, memory, block, 4, 2, true);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, lfo, dry, feedback, stereo } = this;
        const wet = this.wet * CHORUS_3_TAP_LEVEL;
        const readsL = left.output;
        const readsR = right.output;
        // A third of a cycle is 2/3 of a phase unit, the sine taps a further half cycle
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const phase = lfo.process();
            const leftPhase = wrapPhase(phase + 2 / 3);
            const rightPhase = wrapPhase(phase - 2 / 3);
            const leftTriangle = Math.abs(leftPhase);
            const leftSine = raisedCosine(wrapPhase(leftPhase + 1));
            const rightTriangle = Math.abs(rightPhase);
            const rightSine = raisedCosine(wrapPhase(rightPhase + 1));
            let wetL: number;
            let wetR: number;
            if (stereo) {
                left.position[0] = leftTriangle;
                left.position[1] = leftSine;
                right.position[0] = rightTriangle;
                right.position[1] = rightSine;
                left.read(2);
                right.read(2);
                wetL = readsL[0] + readsL[1];
                wetR = readsR[0] + readsR[1];
                left.write(l + feedback * wetL);
                right.write(r + feedback * wetR);
            } else {
                left.position[0] = leftTriangle;
                left.position[1] = leftSine;
                left.position[2] = rightTriangle;
                left.position[3] = rightSine;
                left.read(4);
                wetL = readsL[0] + readsL[1];
                wetR = readsL[2] + readsL[3];
                left.write(0.5 * (l + r) + feedback * wetL);
            }
            outputLeft[i] = l * dry + wetL * wet;
            outputRight[i] = r * dry + wetR * wet;
        }
    }

    protected updateTaps(base: number) {
        const p = this.parameters;
        // Fitted to the MU2000 per depth value. The sine sweeps 657/1024 of the chorus sweep.
        // The margin adds about 1.45 samples per step at each end of the triangle's sweep.
        // The divisor 128 and the offsets 0.09 and 0.46 come from the fit.
        // With 127 the triangle's sweep would be up to 4 samples off the chorus sweep, with 128 it is at most one off.
        const sineSweep = Math.floor((657 * p[1]) / 127 + 0.09);
        const margin = Math.floor((185 * p[1]) / 128 + 0.46);
        const sweep = sineSweep + 2 * margin;
        // The variation's left sine tap reads a sample earlier than the chorus block's
        this.left.setTap(0, base, sweep);
        this.left.setTap(
            1,
            base - (this.variation ? 1 : 0) + margin,
            sineSweep
        );
        this.left.setTap(2, base, sweep);
        this.left.setTap(3, base + margin, sineSweep);
        this.right.setTap(0, base, sweep);
        this.right.setTap(1, base + margin, sineSweep);
        this.feedback = feedbackGain(p[2]) / 2;
    }
}

/**
 * The celeste program: three taps on sine sweeps (`raisedCosine`). The variation and insertion blocks use the bent
 * triangle (`bentTriangle`) instead, the S-YXG50 the plain triangle. A is on the left at the LFO, B on the right a
 * third of a cycle ahead, C on both sides a third behind and 64 samples later (`CELESTE_C_LATE`), as measured on the
 * MU2000. In the stereo mode the left line holds A and C, the right line B and C. The feedback follows the chorus
 * law, from A (and B into the right line). Each tap is 1.2 dB under the line (`CELESTE_TAP_LEVEL`, -1.6 dB against
 * the S-YXG50).
 */
abstract class XGCelesteProgram extends XGChorusBase {
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        // A and C on the left line, B and C on the right, in the mono mode B on the left line too
        super(sampleRate, memory, block, 3, 2, true);
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, lfo, dry, feedback, stereo } = this;
        const wet = this.wet * CELESTE_TAP_LEVEL;
        const readsL = left.output;
        const readsR = right.output;
        // The chorus block's program sweeps on the sine, the variation's on the bent triangle
        const bent = this.variation;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const phase = lfo.process();
            const pb = wrapPhase(phase + 2 / 3);
            const pc = wrapPhase(phase - 2 / 3);
            const a = bent ? bentTriangle(phase) : raisedCosine(phase);
            const b = bent ? bentTriangle(pb) : raisedCosine(pb);
            const c = bent ? bentTriangle(pc) : raisedCosine(pc);
            let wetL: number;
            let wetR: number;
            if (stereo) {
                left.position[0] = a;
                left.position[1] = c;
                right.position[0] = b;
                right.position[1] = c;
                left.read(2);
                right.read(2);
                wetL = readsL[0] + readsL[1];
                wetR = readsR[0] + readsR[1];
                left.write(l + feedback * readsL[0]);
                right.write(r + feedback * readsR[0]);
            } else {
                left.position[0] = a;
                left.position[1] = c;
                left.position[2] = b;
                left.read(3);
                wetL = readsL[0] + readsL[1];
                wetR = readsL[2] + readsL[1];
                left.write(0.5 * (l + r) + feedback * readsL[0]);
            }
            outputLeft[i] = l * dry + wetL * wet;
            outputRight[i] = r * dry + wetR * wet;
        }
    }

    protected updateTaps(base: number) {
        const p = this.parameters;
        const sweep = chorusSweep(p[1]);
        this.left.setTap(0, base, sweep);
        this.left.setTap(1, base + CELESTE_C_LATE, sweep);
        this.left.setTap(2, base + this.chorusBlockLate, sweep);
        this.right.setTap(0, base + this.chorusBlockLate, sweep);
        this.right.setTap(1, base + CELESTE_C_LATE, sweep);
        this.feedback = chorusFeedback(p[2]);
    }
}

/**
 * CELESTE 1 (`42 00`), parameters as CHORUS 1. The mid band defaults to +4 dB at 2 kHz.
 * @internal
 */
export class XGCeleste1 extends XGCelesteProgram {
    protected readonly defaults = [
        12, 32, 64, 0, 0, 28, 64, 46, 64, 127, 40, 68, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }
}

/**
 * CELESTE 2 (`42 01`), parameters as CHORUS 1.
 * @internal
 */
export class XGCeleste2 extends XGCelesteProgram {
    protected readonly defaults = [
        28, 18, 90, 2, 0, 28, 62, 42, 60, 84, 40, 68, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }
}

/**
 * CELESTE 3 (`42 02`), parameters as CHORUS 1.
 * @internal
 */
export class XGCeleste3 extends XGCelesteProgram {
    protected readonly defaults = [
        4, 63, 44, 2, 0, 28, 64, 46, 68, 127, 40, 68, 10, 0, 0, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }
}

/**
 * CELESTE 4 (`42 08`), parameters as CHORUS 1, stereo by default.
 * @internal
 */
export class XGCeleste4 extends XGCelesteProgram {
    protected readonly defaults = [
        8, 29, 64, 0, 0, 28, 64, 51, 66, 127, 40, 68, 10, 0, 1, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }
}
