import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";
import {
    bentTriangle,
    LFO,
    raisedCosine,
    wrapPhase
} from "../../../../dsp/lfo";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";
import { ModulatedLine } from "../blocks/modulated_line";
import {
    LFO_START,
    lfoFrequency,
    MODULATION_TAP_LEVEL,
    phaseLead,
    pitchSweep
} from "../conversion";

/**
 * The longest read in 44.1 kHz samples: 1 sample after the input plus the widest sweep.
 */
const LONGEST_READ = 1 + pitchSweep(127);

/**
 * TREMOLO (`46 00`): a tap per side, 1 sample of 44.1 kHz after the input (the S-YXG50 reads 1.47 ms later), on a
 * near sine sweep (`bentTriangle`, the S-YXG50 smooths the triangle with a one-pole and a bias at slow rates) that
 * lowers the gain (AM depth, at 127 down to silence) and delays the read (PM depth, up to 2.8 ms) together. The right
 * side leads the left by the LFO phase difference. In the mono input mode both sides read one line fed by the average
 * of the inputs, in the stereo mode each input has its own. The output is the effect alone (no Dry/Wet), 3 dB above
 * the line at full gain.
 * Parameters: 1 LFO frequency, 2 AM depth, 3 PM depth, 6-9 input EQ (low and high shelf), 11-13 EQ mid frequency,
 * gain and width, 14 LFO phase difference, 15 input mode (mono, stereo).
 * @internal
 */
export class XGTremolo extends XGEffect {
    protected readonly defaults = [
        83, 56, 0, 0, 0, 28, 64, 46, 64, 127, 40, 64, 10, 64, 0, 0
    ] as const;
    protected readonly ranges = {
        9: [1, 127],
        ...inputEQRanges(5, 10),
        13: [4, 124],
        14: [0, 1]
    } as const;
    private readonly eq;
    private readonly lfo;
    private readonly left;
    private readonly right;
    private stereo = false;
    private amplitude = 0;
    /**
     * How far the right side leads the left in LFO phase units (2 per cycle).
     */
    private rightLead = 0;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 5, 10);
        this.lfo = new LFO(sampleRate);
        this.left = new ModulatedLine(sampleRate, memory, 2, LONGEST_READ);
        this.right = new ModulatedLine(sampleRate, memory, 1, LONGEST_READ);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, left, right, lfo, amplitude, rightLead, stereo } = this;
        const readsL = left.output;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const p = lfo.process();
            const u = bentTriangle(p);
            const v = bentTriangle(wrapPhase(p + rightLead));
            let tapL: number;
            let tapR: number;
            if (stereo) {
                left.position[0] = u;
                right.position[0] = v;
                left.read(1);
                right.read(1);
                left.write(l);
                right.write(r);
                tapL = readsL[0];
                tapR = right.output[0];
            } else {
                left.position[0] = u;
                left.position[1] = v;
                left.read(2);
                left.write(0.5 * (l + r));
                tapL = readsL[0];
                tapR = readsL[1];
            }
            outputLeft[i] = tapL * MODULATION_TAP_LEVEL * (1 - amplitude * u);
            outputRight[i] = tapR * MODULATION_TAP_LEVEL * (1 - amplitude * v);
        }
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
        this.amplitude = p[1] / 127;
        const sweep = pitchSweep(p[2]);
        this.left.setTap(0, 1, sweep);
        this.left.setTap(1, 1, sweep);
        this.right.setTap(0, 1, sweep);
        this.rightLead = phaseLead(p[13]);
        const stereo = p[14] === 1;
        // The right line starts from silence when the mode turns stereo
        if (stereo && !this.stereo) this.right.clear();
        this.stereo = stereo;
    }
}

/**
 * The cubic soft clip of the smooth pan directions: a sine pushed toward its ends, `(3 v - v^3) / 2` of the sine
 * `v` (-1 to 1), so it rests a while at each side.
 * @param phase The LFO phase, -1 to 1.
 */
function softPan(phase: number) {
    const v = 2 * raisedCosine(phase) - 1;
    return 0.5 + 0.25 * v * (3 - v * v);
}

/**
 * The near square of the L/R direction: the sine times 7.75, clipped, so a move takes 2 % of the cycle.
 * @param phase The LFO phase, -1 to 1.
 */
function hardPan(phase: number) {
    return Math.max(0, Math.min(1, 0.5 + 7.75 * (2 * raisedCosine(phase) - 1)));
}

/**
 * The LFO phase leads of the left and right sides per pan direction (0-5: L<->R, L->R, L<-R, L turn, R turn, L/R),
 * in phase units (2 per cycle): half a cycle apart, a sixth, a quarter (the turns) or half (L/R).
 */
const DIRECTIONS = [
    [0, 1],
    [1 / 3, 0],
    [0, 1 / 3],
    [1 / 2, 0],
    [0, 1 / 2],
    [0, 1]
] as const;

/**
 * AUTO PAN (`47 00`): a tap per side of a line fed by the average of both inputs, 1 sample of 44.1 kHz after the
 * input, whose gain falls by the L/R depth as the LFO moves it away. The directions set the sides' LFO phases. The
 * MU2000 shapes the sine with a cubic soft clip (the S-YXG50 uses a smoothed triangle), and L/R with a steep clipped
 * sine (the S-YXG50 a trapezoid). The turning directions also delay the reads by the F/R depth (up to 2.8 ms) as the
 * gain falls. The output is the effect alone (no Dry/Wet), at the line's level at full gain.
 * Parameters: 1 LFO frequency, 2 L/R depth, 3 F/R depth, 4 pan direction, 6-9 input EQ (low and high shelf),
 * 11-13 EQ mid frequency, gain and width.
 * @internal
 */
export class XGAutoPan extends XGEffect {
    protected readonly defaults = [
        76, 80, 32, 5, 0, 28, 64, 46, 64, 127, 40, 64, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        3: [0, 5],
        9: [1, 127],
        ...inputEQRanges(5, 10)
    } as const;
    private readonly eq;
    private readonly lfo;
    private readonly line;
    private amplitude = 0;
    private leftLead = 0;
    private rightLead = 1;
    private hard = false;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 5, 10);
        this.lfo = new LFO(sampleRate);
        this.line = new ModulatedLine(sampleRate, memory, 2, LONGEST_READ);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, line, lfo, amplitude, leftLead, rightLead, hard } = this;
        const { output, position } = line;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const p = lfo.process();
            const pl = wrapPhase(p + leftLead);
            const pr = wrapPhase(p + rightLead);
            const x = hard ? hardPan(pl) : softPan(pl);
            const y = hard ? hardPan(pr) : softPan(pr);
            position[0] = x;
            position[1] = y;
            line.read(2);
            line.write(0.5 * (l + r));
            outputLeft[i] = output[0] * (1 - amplitude * x);
            outputRight[i] = output[1] * (1 - amplitude * y);
        }
    }

    public clear() {
        this.eq.clear();
        this.line.clear();
        this.lfo.phase = LFO_START;
    }

    protected update() {
        const p = this.parameters;
        this.eq.set(p);
        this.lfo.setRate(lfoFrequency(p[0]));
        this.amplitude = p[1] / 127;
        const direction = p[3];
        const leads = DIRECTIONS[direction];
        this.leftLead = leads[0];
        this.rightLead = leads[1];
        this.hard = direction === 5;
        // Front and back only for the turns
        const sweep = direction === 3 || direction === 4 ? pitchSweep(p[2]) : 0;
        this.line.setTap(0, 1, sweep);
        this.line.setTap(1, 1, sweep);
    }
}
