import type { DelayMemory } from "../../../../dsp/delay_memory";
import type { XGBlock } from "../enums";
import { ChamberlinBandPass } from "../../../../dsp/state_variable_filter";
import { inputEQRanges } from "../blocks/input_eq";
import { DriveSection, type DriveVoicing } from "../blocks/drive_section";
import { DISTORTION_VOICING } from "./drives";
import {
    driveCompensation,
    driveGain,
    edgeFactor,
    wahCutoff,
    XG_GRID_RATE
} from "../conversion";
import { INPUT_LEVEL } from "../levels";
import { XGSweepEffect } from "./sweep_effect";

/**
 * The gain into the drive's clip stack at drive 127, relative to the wah's output (MU2000 measurement, DISTORTION's
 * within 0.02 dB).
 */
const DRIVE_STACK_GAIN = 2039 * INPUT_LEVEL;

/**
 * The drive's output for a fully clipped signal at drive 10 or more (MU2000 measurement, DISTORTION's at its default
 * output level 48 within 0.05 dB).
 */
const DRIVE_LEVEL = 0.0191 / INPUT_LEVEL;

/**
 * The clip stack's edge, DISTORTION's default (fitted 120.3 on the MU2000).
 */
const DRIVE_EDGE = 120;

/**
 * The drive's input band and output low pass: DISTORTION's (with a 9 kHz output low pass) except the input high pass,
 * fitted to the MU2000 at 23 Hz where DISTORTION has 20 Hz.
 */
const DRIVE_VOICING: DriveVoicing = {
    ...DISTORTION_VOICING,
    inputHighPass: 23
};
const DRIVE_OUTPUT_LOW_PASS = 9000;

/**
 * The drive's low shelf (corner in Hz, gain in dB), fitted to the MU2000 within 0.3 dB from 30 Hz to 1 kHz, where
 * DISTORTION's default is 200 Hz +8 dB. Its mid band is DISTORTION's default, +10 dB at 2.8 kHz with a Q of 1.
 */
const DRIVE_SHELF = [227, 6.4] as const;
const DRIVE_MID = [2800, 1, 10] as const;

/**
 * AUTO WAH (`4E 00`): per side the input EQ, then a resonant band pass swept by a triangle LFO: the MU2000's
 * Chamberlin band pass at 44.1 kHz (`ChamberlinBandPass`). The sweep (`XGSweepEffect`) runs from the cutoff
 * (parameter 3) through the cutoff table (`wahCutoff`). The resonance (parameter 4) is the band's Q times 10.
 *
 * A drive above 0 (parameter 11) puts the MU2000's drive behind the wah: the average of both sides' wah outputs
 * (dry and wet mixed) is driven, and the drive's output is mixed with the wah's output by Dry/Wet once more. So at
 * Dry/Wet 64 the input, the wah, the driven input and the driven wah each come out at half level. With Dry/Wet at
 * 127 (the default) it is the driven wah alone, the same on both sides. The drive is DISTORTION's drive section at
 * its default voicing with the measured differences above (`DRIVE_*`). The MU2000 loses this path's low level and
 * low frequency content in its fixed point (a quiet 100 Hz tone through drive 32 drops out under -50 dBFS, a 1.1 kHz
 * one under -93 dBFS), which is not kept.
 * Parameters: 1 LFO frequency, 2 depth, 3 cutoff, 4 resonance, 6-9 input EQ, 10 Dry/Wet, 11 drive.
 * @internal
 */
export class XGAutoWah extends XGSweepEffect {
    protected readonly defaults = [
        70, 56, 39, 25, 0, 28, 66, 46, 64, 127, 0, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        3: [10, 120],
        9: [1, 127],
        ...inputEQRanges(5)
    } as const;
    private readonly filterLeft;
    private readonly filterRight;
    private readonly drive;
    private driven = false;
    /**
     * The drive's output level.
     */
    private driveLevel = 0;
    /**
     * The filter damping.
     */
    private damping = 1;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.filterLeft = new ChamberlinBandPass(sampleRate, XG_GRID_RATE);
        this.filterRight = new ChamberlinBandPass(sampleRate, XG_GRID_RATE);
        this.drive = new DriveSection(sampleRate);
        this.drive.setVoicing(DRIVE_VOICING, DRIVE_OUTPUT_LOW_PASS);
        this.drive.shelf.setLowShelfPlateau(...DRIVE_SHELF);
        this.drive.mid.setPeaking(...DRIVE_MID);
        this.reset();
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { eq, filterLeft, filterRight, lfo, bottom, span, damping } =
            this;
        const { drive, driven, driveLevel, dry, wet } = this;
        for (let i = 0; i < sampleCount; i++) {
            const l = eq.processLeft(inputLeft[i]);
            const r = eq.processRight(inputRight[i]);
            const f = wahCutoff(bottom + span * Math.abs(lfo.process()));
            // The band pass follows the sweep every sample, designed once for both sides
            // Away from 44.1 kHz that design takes a square root, an arctangent and a tangent, the type's largest cost
            // We keep it per sample, as updating it less often would step the sweep
            filterLeft.set(f, damping);
            filterRight.follow(filterLeft);
            const wahLeft = l * dry + filterLeft.process(l) * wet;
            const wahRight = r * dry + filterRight.process(r) * wet;
            if (driven) {
                const d = wet * (driveLevel * drive.process(wahLeft, wahRight));
                outputLeft[i] = drive.left * dry + d;
                outputRight[i] = drive.right * dry + d;
            } else {
                outputLeft[i] = wahLeft;
                outputRight[i] = wahRight;
            }
        }
    }

    public clear() {
        super.clear();
        this.filterLeft.clear();
        this.filterRight.clear();
        this.drive.clear();
    }

    protected update() {
        super.update();
        const p = this.parameters;
        this.damping = 10 / p[3];
        // The drive starts from silence when it comes on
        if (p[10] > 0 && !this.driven) this.drive.clear();
        this.driven = p[10] > 0;
        if (this.driven) {
            this.drive.setDrive(
                DRIVE_STACK_GAIN * driveGain(p[10]),
                edgeFactor(DRIVE_EDGE)
            );
            this.driveLevel = DRIVE_LEVEL * driveCompensation(p[10]);
        }
    }
}
