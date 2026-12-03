import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import { bentTriangle, LFO, wrapPhase } from "../../../../dsp/lfo";
import { InputEQ, inputEQRanges } from "../blocks/input_eq";
import { ModulatedLine } from "../blocks/modulated_line";
import {
    LFO_START,
    lfoFrequency,
    MODULATION_TAP_LEVEL,
    pitchSweep
} from "../conversion";

/**
 * ROTARY SP (`45 00`): four taps of a line fed by the average of both inputs, no horn and drum split and no speed
 * switch. A (left), B (right) and C (both sides) sweep on a near sine (`bentTriangle`, the S-YXG50 smooths the
 * triangle with a one-pole) a third of a cycle apart (B ahead of A, C behind), and their gain falls with the sweep
 * (amplitude modulation, 6 dB at full depth on the MU2000, 9.5 dB on the S-YXG50). D (both sides) sweeps at twice the
 * LFO frequency a quarter of its cycle ahead, without amplitude modulation. Every sweep starts 1 sample of 44.1 kHz
 * after the input (the S-YXG50 sweeps from a quarter of the depth on). The input EQ colors the dry path as well, its
 * mid band defaults to a -12 dB notch at 900 Hz on the MU2000. Dry/Wet is the equal power law.
 * Parameters: 1 LFO frequency, 2 LFO depth, 6-9 input EQ (low and high shelf), 10 Dry/Wet, 11-13 EQ mid frequency,
 * gain and width.
 * @internal
 */
export class XGRotarySpeaker extends XGEffect {
    protected readonly defaults = [
        81, 35, 0, 0, 0, 24, 60, 45, 54, 127, 33, 52, 30, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        9: [1, 127],
        ...inputEQRanges(5, 10)
    } as const;
    protected readonly mixLaw = XGMixLaws.equalPower;
    private readonly eq;
    private readonly line;
    private readonly lfo;
    /**
     * The LFO of tap D, at twice the frequency.
     */
    private readonly double;
    /**
     * How much of a tap's gain the end of its sweep takes away.
     */
    private amplitude = 0;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.eq = new InputEQ(sampleRate, 5, 10);
        this.lfo = new LFO(sampleRate);
        this.double = new LFO(sampleRate);
        this.line = new ModulatedLine(
            sampleRate,
            memory,
            4,
            1 + pitchSweep(127)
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
        const { eq, line, lfo, double, dry, amplitude } = this;
        const { output, position } = line;
        // A tap's gain at the start of its sweep
        const wet = this.wet * MODULATION_TAP_LEVEL;
        // A third of a cycle is 2/3 of a phase unit, a quarter is 1/2
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const p = lfo.process();
            const a = bentTriangle(p);
            const b = bentTriangle(wrapPhase(p + 2 / 3));
            const c = bentTriangle(wrapPhase(p - 2 / 3));
            position[0] = a;
            position[1] = b;
            position[2] = c;
            position[3] = bentTriangle(wrapPhase(double.process() + 0.5));
            line.read(4);
            line.write(0.5 * (l + r));
            const shared = output[2] * (1 - amplitude * c) + output[3];
            outputLeft[i] =
                l * dry + (output[0] * (1 - amplitude * a) + shared) * wet;
            outputRight[i] =
                r * dry + (output[1] * (1 - amplitude * b) + shared) * wet;
        }
    }

    public clear() {
        this.eq.clear();
        this.line.clear();
        this.lfo.phase = LFO_START;
        this.double.phase = LFO_START;
    }

    protected update() {
        const p = this.parameters;
        this.eq.set(p);
        const hz = lfoFrequency(p[0]);
        this.lfo.setRate(hz);
        this.double.setRate(2 * hz);
        const sweep = pitchSweep(p[1]);
        for (let tap = 0; tap < 4; tap++) this.line.setTap(tap, 1, sweep);
        // The amplitude depth saturates from 32 up
        this.amplitude = (0.5 * Math.min(4 * p[1], 127)) / 127;
    }
}
