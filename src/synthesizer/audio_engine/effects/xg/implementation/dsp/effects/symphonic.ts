import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import { bentTriangle, LFO, wrapPhase } from "../../../../dsp/lfo";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";
import { ModulatedLine } from "../blocks/modulated_line";
import {
    LFO_START,
    lfoFrequency,
    LONGEST_OFFSET,
    offsetSamples,
    symphonicFastSweep,
    symphonicSlowSweep
} from "../conversion";

/**
 * The spacing of the symphonic's taps in 44.1 kHz samples.
 */
const TAP_SPACING = 64;

/**
 * SYMPHONIC (`44 00`): three taps of a line fed by the average of both inputs, A on the left, B on the right and
 * C on both, 64 samples of 44.1 kHz apart from 2 samples after the delay offset (A, C, B). Each tap sweeps away from
 * its start by a slow sine (the LFO frequency) plus a fast triangle at 8 times the frequency. B runs a third of a
 * cycle ahead of A on both LFOs, C a third behind. The MU2000 sweeps from the start (the S-YXG50 sweeps the middle
 * half of a sweep twice as large, 0.7 ms later at the defaults) with a near sine (`bentTriangle`, the S-YXG50 smooths
 * the triangle with a one-pole), and its taps are at the line's level (+1.6 dB against the S-YXG50).
 * The input EQ colors the dry path as well, Dry/Wet is the equal power law.
 * Parameters: 1 LFO frequency, 2 LFO depth, 3 delay offset, 6-9 input EQ (low and high shelf), 10 Dry/Wet,
 * 11-13 EQ mid frequency, gain and width.
 * @internal
 */
export class XGSymphonic extends XGEffect {
    protected readonly defaults = [
        12, 25, 16, 0, 0, 28, 64, 46, 64, 127, 46, 64, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        9: [1, 127],
        ...inputEQRanges(5, 10)
    } as const;
    protected readonly mixLaw = XGMixLaws.equalPower;
    private readonly eq;
    private readonly line;
    private readonly slow;
    private readonly fast;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 5, 10);
        this.slow = new LFO(sampleRate);
        this.fast = new LFO(sampleRate);
        // At full depth from LFO value 104 on, a tap moves faster than the line runs, so its read runs backward
        // At 48 kHz such a tap crosses more than a 44.1 kHz sample per sample, where its all-pass reads start again
        // We keep the all-pass read there (`ModulatedLine`), as such a sweep is noise more than pitch
        this.line = new ModulatedLine(
            sampleRate,
            memory,
            3,
            2 +
                2 * TAP_SPACING +
                LONGEST_OFFSET +
                symphonicSlowSweep(127) +
                symphonicFastSweep(127)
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
        const { eq, line, slow, fast, dry, wet } = this;
        const { output, position, position2 } = line;
        // A third of a cycle is 2/3 of a phase unit
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const p = slow.process();
            const q = fast.process();
            position[0] = bentTriangle(p);
            position2[0] = Math.abs(q);
            position[1] = bentTriangle(wrapPhase(p + 2 / 3));
            position2[1] = Math.abs(wrapPhase(q + 2 / 3));
            position[2] = bentTriangle(wrapPhase(p - 2 / 3));
            position2[2] = Math.abs(wrapPhase(q - 2 / 3));
            line.read(3);
            line.write(0.5 * (l + r));
            outputLeft[i] = l * dry + (output[0] + output[2]) * wet;
            outputRight[i] = r * dry + (output[1] + output[2]) * wet;
        }
    }

    public clear() {
        this.eq.clear();
        this.line.clear();
        this.slow.phase = LFO_START;
        this.fast.phase = LFO_START;
    }

    protected update() {
        const p = this.parameters;
        this.eq.set(p);
        const hz = lfoFrequency(p[0]);
        this.slow.setRate(hz);
        this.fast.setRate(8 * hz);
        const base = 2 + offsetSamples(p[2]);
        const slowDepth = symphonicSlowSweep(p[1]);
        const fastDepth = symphonicFastSweep(p[1]);
        this.line.setTap(0, base, slowDepth, fastDepth);
        this.line.setTap(1, base + 2 * TAP_SPACING, slowDepth, fastDepth);
        this.line.setTap(2, base + TAP_SPACING, slowDepth, fastDepth);
    }
}
