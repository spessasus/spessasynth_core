import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { SVFSection } from "../../../../dsp/svf_section";
import { DelayLine } from "../../../../dsp/delay_line";
import { FixedRead } from "../../../../dsp/fixed_read";
import { ClipStack } from "./clip_stack";

/**
 * The fixed filters of a drive: the input band (first order, unity in the pass band, 0 for none) and the output low
 * pass's Q and pass band gain (second order, its corner is a parameter).
 * @internal
 */
export interface DriveVoicing {
    inputHighPass: number;
    inputLowPass: number;
    outputQ: number;
    outputGain: number;
}

/**
 * The MU2000's drive section, which DISTORTION, OVER DRIVE, AMP SIMULATOR and the auto wah's drive share: the average
 * of both inputs through the input band, the clip stack, the output low pass and two EQ sections the type designs (a
 * first order `shelf` and a second order `mid`). The type sets the gain into the stack (`driveGain`) and scales the
 * output (with `driveCompensation` under drive 10).
 *
 * Below 44.1 kHz the stack runs at twice the rate and lags, so `left` and `right` hold the input's sides delayed by
 * the same time, for the type's dry path.
 * @internal
 */
export class DriveSection {
    /**
     * The first order EQ section behind the output low pass: the user low shelf or a cabinet's.
     */
    public readonly shelf;
    /**
     * The second order EQ section behind it: the user mid band or a cabinet's.
     */
    public readonly mid;
    /**
     * This sample's mono input after the input high pass (before the input low pass), which DISTORTION's noise gate
     * follows.
     */
    public detector = 0;
    /**
     * This sample's input sides, delayed like the output.
     */
    public left = 0;
    public right = 0;
    private readonly highPass;
    private readonly lowPass;
    private readonly stack;
    private readonly outputFilter;
    private readonly delayLeft;
    private readonly delayRight;
    /**
     * The reads of the stack's latency on the delay lines.
     */
    private readonly dryLeft = new FixedRead(true);
    private readonly dryRight = new FixedRead(true);

    public constructor(sampleRate: number) {
        this.highPass = new FirstOrderFilter(sampleRate);
        this.lowPass = new FirstOrderFilter(sampleRate);
        this.stack = new ClipStack(sampleRate);
        this.outputFilter = new SVFSection(sampleRate);
        this.shelf = new FirstOrderFilter(sampleRate);
        this.mid = new SVFSection(sampleRate);
        const latency = this.stack.latency;
        this.delayLeft =
            latency > 0 ? new DelayLine(Math.ceil(latency) + 8) : null;
        this.delayRight =
            latency > 0 ? new DelayLine(Math.ceil(latency) + 8) : null;
        this.dryLeft.set(latency);
        this.dryRight.set(latency);
    }

    /**
     * @param gain The small-signal gain into the clip stack.
     * @param edge The edge factor (`edgeFactor`).
     */
    public setDrive(gain: number, edge: number) {
        this.stack.set(gain, edge);
    }

    /**
     * @param voicing The fixed filters.
     * @param lowPass The output low pass's corner in Hz.
     */
    public setVoicing(voicing: DriveVoicing, lowPass: number) {
        if (voicing.inputHighPass > 0) {
            this.highPass.setHighPass(voicing.inputHighPass);
        } else {
            this.highPass.setOff();
        }
        if (voicing.inputLowPass > 0) {
            this.lowPass.setLowPass(voicing.inputLowPass);
        } else {
            this.lowPass.setOff();
        }
        const w = this.outputFilter.prewarp(lowPass);
        this.outputFilter.setAnalog(
            0,
            0,
            voicing.outputGain * w * w,
            1,
            w / voicing.outputQ,
            w * w
        );
    }

    /**
     * Drives the average of both sides.
     * @param left The left input.
     * @param right The right input.
     * @returns The section's output, the same for both sides.
     */
    public process(left: number, right: number) {
        const x = this.highPass.process(0.5 * (left + right));
        this.detector = x;
        const y = this.mid.process(
            this.shelf.process(
                this.outputFilter.process(
                    this.stack.process(this.lowPass.process(x))
                )
            )
        );
        const { delayLeft, delayRight } = this;
        if (delayLeft && delayRight) {
            delayLeft.write(left);
            delayRight.write(right);
            this.left = this.dryLeft.read(delayLeft);
            this.right = this.dryRight.read(delayRight);
        } else {
            this.left = left;
            this.right = right;
        }
        return y;
    }

    public clear() {
        this.highPass.clear();
        this.lowPass.clear();
        this.stack.clear();
        this.outputFilter.clear();
        this.shelf.clear();
        this.mid.clear();
        this.delayLeft?.clear();
        this.delayRight?.clear();
        this.detector = 0;
        this.left = 0;
        this.right = 0;
    }
}
