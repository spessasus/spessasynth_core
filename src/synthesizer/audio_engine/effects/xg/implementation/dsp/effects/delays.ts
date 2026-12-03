import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";
import { TappedLine } from "../blocks/tapped_line";
import {
    delaySamples,
    feedbackGain,
    highDampWeight,
    levelGain
} from "../conversion";

/**
 * The longest delay of DELAY L,C,R and L,R in 44.1 kHz samples (1486.0 ms on the MU2000, the S-YXG50 stops at
 * 715 ms).
 */
const LONG_DELAY = delaySamples(14_860);

/**
 * The longest delay of ECHO and CROSS DELAY in 44.1 kHz samples (743.0 ms on the MU2000, the S-YXG50 stops at
 * 355 ms).
 */
const SHORT_DELAY = delaySamples(7430);

/**
 * The ranges every delay shares: Dry/Wet (parameter 10, the balance law) and the stereo input EQ (parameters 13-16),
 * which colors the dry path as well.
 */
const COMMON_RANGES = { 9: [1, 127], ...inputEQRanges(12) } as const;

/**
 * The line options of a delay whose given taps feed back. Every delay's feedback goes through the High Damp: the
 * feedback tap averaged with its read one 44.1 kHz sample later (`highDampWeight` on the tap, the rest on the later
 * read, which is not read at High Damp 10, where its weight is 0). That is the MU2000's average of two neighboring
 * samples, kept on its grid: a first order filter at a higher rate has no zero at 22.05 kHz, so its top octave would
 * be off on every pass. Both reads are band-limited: the High Damp averages the two, so the all-pass read's phase
 * drift in the top octave would move the damping's response, and a strong feedback repeats that on every pass.
 * @param taps The taps that feed back.
 */
function feedbackTaps(...taps: number[]) {
    return { later: taps, bandLimited: taps };
}

/**
 * The base of the delays: the stereo input EQ (parameters 13-16), which colors the dry path as well, and Dry/Wet by the
 * balance law.
 */
abstract class XGDelayEffect extends XGEffect {
    protected readonly mixLaw = XGMixLaws.balance;
    protected readonly eq;

    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 12);
    }

    public clear() {
        this.eq.clear();
    }

    protected update() {
        this.eq.set(this.parameters);
    }
}

/**
 * DELAY L,C,R (`05 00`): one line fed by the average of both inputs, a left, a right and a center tap, and a
 * feedback tap of its own. The center tap reaches both sides at its level.
 * Parameters: 1-3 left, right, center delay, 4 feedback delay (0.1 ms steps), 5 feedback level, 6 center level,
 * 7 High Damp, 10 Dry/Wet, 13-16 input EQ.
 * @internal
 */
export class XGDelayLCR extends XGDelayEffect {
    protected readonly defaults = [
        3333, 1667, 5000, 5000, 74, 100, 10, 0, 0, 32, 0, 60, 28, 64, 46, 64
    ] as const;
    protected readonly ranges = {
        0: [1, 14_860],
        1: [1, 14_860],
        2: [1, 14_860],
        3: [1, 14_860],
        4: [1, 127],
        6: [1, 10],
        ...COMMON_RANGES
    } as const;
    private readonly line;
    private feedback = 0;
    private centerLevel = 0;
    private damp = 1;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        // Tap 3 feeds back
        this.line = new TappedLine(
            sampleRate,
            memory,
            4,
            LONG_DELAY,
            feedbackTaps(3)
        );
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, line, dry, wet, damp, feedback, centerLevel } = this;
        const { output, later } = line;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            line.read();
            const center = output[2] * centerLevel;
            const back = damp * output[3] + (1 - damp) * later[0];
            line.write(0.5 * (l + r) + feedback * back);
            outputLeft[i] = l * dry + (output[0] + center) * wet;
            outputRight[i] = r * dry + (output[1] + center) * wet;
        }
    }

    public clear() {
        super.clear();
        this.line.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        for (let tap = 0; tap < 4; tap++) {
            this.line.setTap(tap, delaySamples(p[tap]));
        }
        this.feedback = feedbackGain(p[4]);
        this.centerLevel = levelGain(p[5]);
        this.damp = highDampWeight(p[6]);
        this.line.setLaterReads(this.damp !== 1);
    }
}

/**
 * DELAY L,R (`06 00`): one line fed by the average of both inputs, a left and a right tap, and two feedback taps
 * that each feed back half the level.
 * Parameters: 1-2 left and right delay, 3-4 feedback delays 1 and 2 (0.1 ms steps), 5 feedback level,
 * 6 High Damp, 10 Dry/Wet, 13-16 input EQ.
 * @internal
 */
export class XGDelayLR extends XGDelayEffect {
    protected readonly defaults = [
        2500, 3750, 3752, 3750, 87, 10, 0, 0, 0, 32, 0, 60, 28, 64, 46, 64
    ] as const;
    protected readonly ranges = {
        0: [1, 14_860],
        1: [1, 14_860],
        2: [1, 14_860],
        3: [1, 14_860],
        4: [1, 127],
        5: [1, 10],
        ...COMMON_RANGES
    } as const;
    private readonly line;
    private feedback = 0;
    private damp = 1;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        // Taps 2 and 3 feed back
        this.line = new TappedLine(
            sampleRate,
            memory,
            4,
            LONG_DELAY,
            feedbackTaps(2, 3)
        );
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, line, dry, wet, damp } = this;
        const { output, later } = line;
        const half = this.feedback / 2;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            line.read();
            const back =
                damp * (output[2] + output[3]) +
                (1 - damp) * (later[0] + later[1]);
            line.write(0.5 * (l + r) + half * back);
            outputLeft[i] = l * dry + output[0] * wet;
            outputRight[i] = r * dry + output[1] * wet;
        }
    }

    public clear() {
        super.clear();
        this.line.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        for (let tap = 0; tap < 4; tap++) {
            this.line.setTap(tap, delaySamples(p[tap]));
        }
        this.feedback = feedbackGain(p[4]);
        this.damp = highDampWeight(p[5]);
        this.line.setLaterReads(this.damp !== 1);
    }
}

/**
 * ECHO (`07 00`): a line per side, each with its own feedback and a second tap at the delay 2 level.
 * Parameters: 1 left delay, 2 left feedback, 3 right delay, 4 right feedback, 5 High Damp, 6-7 left and right
 * delay 2, 8 delay 2 level, 10 Dry/Wet, 13-16 input EQ.
 * @internal
 */
export class XGEcho extends XGDelayEffect {
    protected readonly defaults = [
        1700, 80, 1780, 80, 10, 1700, 1780, 0, 0, 40, 0, 60, 28, 64, 46, 64
    ] as const;
    protected readonly ranges = {
        0: [1, 7430],
        1: [1, 127],
        2: [1, 7430],
        3: [1, 127],
        4: [1, 10],
        5: [1, 7430],
        6: [1, 7430],
        ...COMMON_RANGES
    } as const;
    private readonly left;
    private readonly right;
    private feedbackLeft = 0;
    private feedbackRight = 0;
    private delay2Level = 0;
    private damp = 1;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        // Tap 0 feeds back, tap 1 is the second delay
        const line = () =>
            new TappedLine(sampleRate, memory, 2, SHORT_DELAY, feedbackTaps(0));
        this.left = line();
        this.right = line();
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, dry, wet, damp, delay2Level } = this;
        const tapsL = left.output;
        const tapsR = right.output;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            left.read();
            right.read();
            const backL = damp * tapsL[0] + (1 - damp) * left.later[0];
            const backR = damp * tapsR[0] + (1 - damp) * right.later[0];
            left.write(l + this.feedbackLeft * backL);
            right.write(r + this.feedbackRight * backR);
            outputLeft[i] = l * dry + (tapsL[0] + tapsL[1] * delay2Level) * wet;
            outputRight[i] =
                r * dry + (tapsR[0] + tapsR[1] * delay2Level) * wet;
        }
    }

    public clear() {
        super.clear();
        this.left.clear();
        this.right.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        this.left.setTap(0, delaySamples(p[0]));
        this.left.setTap(1, delaySamples(p[5]));
        this.right.setTap(0, delaySamples(p[2]));
        this.right.setTap(1, delaySamples(p[6]));
        this.feedbackLeft = feedbackGain(p[1]);
        this.feedbackRight = feedbackGain(p[3]);
        this.damp = highDampWeight(p[4]);
        this.left.setLaterReads(this.damp !== 1);
        this.right.setLaterReads(this.damp !== 1);
        this.delay2Level = levelGain(p[7]);
        // Without its level the second tap is not read
        const reads = this.delay2Level === 0 ? 1 : 2;
        this.left.setReadCount(reads);
        this.right.setReadCount(reads);
    }
}

/**
 * CROSS DELAY (`08 00`): two lines feeding each other, so the echoes alternate between the sides. Each crossing goes
 * through the feedback level and the High Damp. The input select sends the average of both inputs into the line
 * that reaches the right first (L) or the left first (R), or each input into its own line (L&R).
 * Parameters: 1 L to R delay, 2 R to L delay, 3 feedback level, 4 input select (L, R, L&R), 5 High Damp,
 * 10 Dry/Wet, 13-16 input EQ.
 * @internal
 */
export class XGCrossDelay extends XGDelayEffect {
    protected readonly defaults = [
        1700, 1750, 111, 1, 10, 0, 0, 0, 0, 32, 0, 60, 28, 64, 46, 64
    ] as const;
    protected readonly ranges = {
        0: [1, 7430],
        1: [1, 7430],
        2: [1, 127],
        3: [0, 2],
        4: [1, 10],
        ...COMMON_RANGES
    } as const;
    /**
     * The line read toward the right, after the L to R delay.
     */
    private readonly toRight;
    /**
     * The line read toward the left, after the R to L delay.
     */
    private readonly toLeft;
    private feedback = 0;
    private inputSelect = 0;
    private damp = 1;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        const line = () =>
            new TappedLine(sampleRate, memory, 1, SHORT_DELAY, feedbackTaps(0));
        this.toRight = line();
        this.toLeft = line();
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, toRight, toLeft, dry, wet, damp, feedback } = this;
        const { inputSelect } = this;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            toRight.read();
            toLeft.read();
            const right = toRight.output[0];
            const left = toLeft.output[0];
            // L and R send the average into one line, L&R each side into its own
            const mono = 0.5 * (l + r);
            const intoRight =
                inputSelect === 0 ? mono : inputSelect === 2 ? l : 0;
            const intoLeft =
                inputSelect === 1 ? mono : inputSelect === 2 ? r : 0;
            const backFromLeft = damp * left + (1 - damp) * toLeft.later[0];
            const backFromRight = damp * right + (1 - damp) * toRight.later[0];
            toRight.write(intoRight + feedback * backFromLeft);
            toLeft.write(intoLeft + feedback * backFromRight);
            outputLeft[i] = l * dry + left * wet;
            outputRight[i] = r * dry + right * wet;
        }
    }

    public clear() {
        super.clear();
        this.toRight.clear();
        this.toLeft.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        this.toRight.setTap(0, delaySamples(p[0]));
        this.toLeft.setTap(0, delaySamples(p[1]));
        this.feedback = feedbackGain(p[2]);
        this.inputSelect = p[3];
        this.damp = highDampWeight(p[4]);
        this.toRight.setLaterReads(this.damp !== 1);
        this.toLeft.setLaterReads(this.damp !== 1);
    }
}
