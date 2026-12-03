import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGBlocks, XGMixLaws } from "../enums";
import type { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { FLUSH } from "../../../../dsp/first_order_filter";
import type { SVFSection } from "../../../../dsp/svf_section";
import { DriveSection, type DriveVoicing } from "../blocks/drive_section";
import {
    driveCompensation,
    driveGain,
    edgeFactor,
    eqFrequency,
    eqGain,
    eqQ,
    levelGain
} from "../conversion";
import { INPUT_LEVEL } from "../levels";

/**
 * The gain into the clip stack at drive 127, relative to the effect's input (MU2000 measurement).
 */
const STACK_GAIN = 2034 * INPUT_LEVEL;

/**
 * The wet peak of a fully clipped signal at output level 127 and drive 10 or more (MU2000 measurement).
 */
const STACK_LEVEL = 0.1326 / INPUT_LEVEL;

/**
 * The noise gate (insertion blocks only), measured on the MU2000. It follows the peak of the input after the
 * input high pass (before the input low pass and the drive), holds it for a moment and then releases it toward the
 * input's level. The wet signal is muted under -64.3 dBFS, passes at full level from -57.7 dBFS on and in between
 * rises linearly with the peak, so a quiet tail fades out over about 60 ms before the cut. The cut comes 25 ms after
 * a drop from 1.3 dB over the lower threshold, 280 ms after a drop from -40 dBFS and 470 ms after one from -20 dBFS.
 */
const GATE_CLOSED = 10 ** (-64.3 / 20);
const GATE_OPEN = 10 ** (-57.7 / 20);
const GATE_HOLD_SECONDS = 0.032;
const GATE_RELEASE_DB_PER_SECOND = 101;

/**
 * The gate's gain rises with this time constant when it opens, a rounded fit: the MU2000 reaches 80 % after 1.75 ms,
 * this one 83 %.
 */
const GATE_ATTACK_SECONDS = 0.001;

/**
 * The MU2000's noise gate of the drive types: a peak follower with a hold and a one-pole release toward the input's
 * level, and a gain that goes from 0 to 1 between the two thresholds.
 */
class NoiseGate {
    private readonly holdLength;
    private readonly release;
    private readonly attack;
    private envelope = 0;
    private hold = 0;
    private gain = 0;

    public constructor(sampleRate: number) {
        this.holdLength = Math.round(GATE_HOLD_SECONDS * sampleRate);
        this.release =
            1 - 10 ** (-GATE_RELEASE_DB_PER_SECOND / 20 / sampleRate);
        this.attack = 1 - Math.exp(-1 / (GATE_ATTACK_SECONDS * sampleRate));
    }

    /**
     * @param x The detector's input sample.
     * @returns The gain of the wet signal.
     */
    public process(x: number) {
        const level = Math.abs(x);
        if (level >= this.envelope) {
            this.envelope = level;
            this.hold = this.holdLength;
        } else if (this.hold > 0) {
            this.hold--;
        } else {
            this.envelope += (level - this.envelope) * this.release;
            if (this.envelope < FLUSH) this.envelope = 0;
        }
        const target = Math.max(
            0,
            Math.min(
                1,
                (this.envelope - GATE_CLOSED) / (GATE_OPEN - GATE_CLOSED)
            )
        );
        // It opens smoothly and closes with the envelope, which reaches the cut on its own
        this.gain =
            target > this.gain
                ? this.gain + (target - this.gain) * this.attack
                : target;
        return this.gain;
    }

    public clear() {
        this.envelope = 0;
        this.hold = 0;
        this.gain = 0;
    }
}

/**
 * The base of DISTORTION, OVER DRIVE and AMP SIMULATOR: the drive section (the average of both inputs through a first
 * order input band, the clip stack between the drive gain and the output level, then the output low pass and two EQ
 * sections, the user low shelf and mid band or an amp cabinet). The wet signal reaches both sides, the dry path is
 * the plain input (equal power Dry/Wet). In the insertion blocks the noise gate mutes the wet signal of a quiet input
 * (the MU2000's variation block has no gate in either connection).
 */
abstract class XGDriveEffect extends XGEffect {
    protected readonly mixLaw = XGMixLaws.equalPower;
    protected readonly section;
    private readonly gate;
    /**
     * Whether the noise gate runs, which only the insertion blocks have.
     */
    private readonly gated;
    /**
     * The gain of the stack's output: the output level and the stack's measured level times the wet gain.
     */
    private output = 0;

    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.section = new DriveSection(sampleRate);
        this.gate = new NoiseGate(sampleRate);
        this.gated = block === XGBlocks.insertion;
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { section, gate, dry, output, gated } = this;
        for (let i = 0; i < sampleCount; i++) {
            const y = section.process(inputLeft[i], inputRight[i]);
            const gateGain = gated
                ? gate.process(INPUT_LEVEL * section.detector)
                : 1;
            const w = gateGain * output * y;
            // The dry path waits for the stack where it runs at twice the rate, so Dry/Wet does not comb
            outputLeft[i] = section.left * dry + w;
            outputRight[i] = section.right * dry + w;
        }
    }

    public clear() {
        this.section.clear();
        this.gate.clear();
    }

    /**
     * Applies the drive, output level and edge, and the voicing's fixed filters.
     * @param drive The drive parameter (0-127).
     * @param output The output level parameter (0-127).
     * @param edge The edge parameter (0-127).
     * @param lowPass The output low pass parameter (34-60, 1 kHz to 20 kHz).
     * @param voicing The type's fixed filters.
     */
    protected updateDrive(
        drive: number,
        output: number,
        edge: number,
        lowPass: number,
        voicing: DriveVoicing
    ) {
        this.section.setDrive(STACK_GAIN * driveGain(drive), edgeFactor(edge));
        this.section.setVoicing(voicing, eqFrequency(lowPass));
        this.output =
            STACK_LEVEL *
            levelGain(output) *
            driveCompensation(drive) *
            this.wet;
    }
}

/**
 * The ranges DISTORTION and OVER DRIVE share.
 */
const DISTORTION_RANGES = {
    1: [4, 40],
    2: [52, 76],
    3: [34, 60],
    6: [14, 54],
    7: [52, 76],
    8: [10, 120],
    9: [1, 127]
} as const;

/**
 * DISTORTION's input band (20 Hz-10 kHz) and its Butterworth-like output low pass.
 * @internal
 */
export const DISTORTION_VOICING: DriveVoicing = {
    inputHighPass: 20,
    inputLowPass: 10_000,
    outputQ: 0.7,
    outputGain: 1
};

/**
 * DISTORTION and OVER DRIVE: the drive with a user low shelf and mid band after the output low pass.
 */
abstract class XGDistortionBase extends XGDriveEffect {
    protected readonly ranges = DISTORTION_RANGES;
    protected abstract readonly voicing: DriveVoicing;

    protected update() {
        const p = this.parameters;
        this.updateDrive(p[0], p[4], p[10], p[3], this.voicing);
        this.section.shelf.setLowShelfPlateau(eqFrequency(p[1]), eqGain(p[2]));
        this.section.mid.setPeaking(eqFrequency(p[6]), eqQ(p[8]), eqGain(p[7]));
    }
}

/**
 * DISTORTION (`49 00`): the input band 20 Hz-10 kHz and a Butterworth-like output low pass.
 * Parameters: 1 drive, 2-3 low shelf frequency (32 Hz-2 kHz) and gain, 4 output low pass (1-20 kHz), 5 output level,
 * 7-9 mid frequency (100 Hz-10 kHz), gain and width, 10 Dry/Wet, 11 edge.
 * @internal
 */
export class XGDistortion extends XGDistortionBase {
    protected readonly defaults = [
        40, 20, 72, 53, 48, 0, 43, 74, 10, 127, 120, 0, 0, 0, 0, 0
    ] as const;
    protected readonly voicing = DISTORTION_VOICING;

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
 * OVER DRIVE (`4A 00`): DISTORTION with a narrower input band (50 Hz-3.2 kHz) and its own defaults.
 * Parameters: as DISTORTION.
 * @internal
 */
export class XGOverdrive extends XGDistortionBase {
    protected readonly defaults = [
        29, 24, 68, 45, 55, 0, 41, 72, 10, 127, 104, 0, 0, 0, 0, 0
    ] as const;
    protected readonly voicing: DriveVoicing = {
        inputHighPass: 50,
        inputLowPass: 3200,
        outputQ: 0.7,
        outputGain: 1
    };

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
 * An amp type of AMP SIMULATOR: the fixed filters and the cabinet's two EQ sections.
 */
interface AmpType extends DriveVoicing {
    cabinet(shelf: FirstOrderFilter, mid: SVFSection): void;
}

/**
 * The amp types as the MU2000 designs them (its coefficients): Off is unfiltered, Stack and Combo have a
 * resonant output low pass (Q 1.5, Stack 8 dB down in the pass band), the S-YXG50's Stack is a first order high shelf
 * at 2.2 kHz where the MU2000 has a second order one at 1.6 kHz.
 */
const AMP_TYPES: readonly AmpType[] = [
    {
        // Off
        inputHighPass: 0,
        inputLowPass: 0,
        outputQ: 0.7,
        outputGain: 1,
        cabinet(shelf, mid) {
            shelf.setOff();
            mid.setOff();
        }
    },
    {
        // Stack: +12 dB under 355 Hz and +12 dB over 1.6 kHz, the high shelf as two +6 dB first order sections
        inputHighPass: 355,
        inputLowPass: 5000,
        outputQ: 1.5,
        outputGain: 10 ** (-8 / 20),
        cabinet(shelf, mid) {
            shelf.setLowShelfPlateau(355, 12);
            const w = mid.prewarp(1600);
            const g = 10 ** (6 / 20);
            mid.setAnalog(g * g, 2 * g * w, w * w, 1, 2 * w, w * w);
        }
    },
    {
        // Combo: +5 dB under 400 Hz, a -6 dB dip at 1 kHz
        inputHighPass: 280,
        inputLowPass: 7000,
        outputQ: 1.5,
        outputGain: 1,
        cabinet(shelf, mid) {
            shelf.setLowShelfPlateau(400, 5);
            mid.setPeaking(1000, 1.9, -6);
        }
    },
    {
        // Tube: +12 dB under 110 Hz, a +12 dB peak at 2.8 kHz
        inputHighPass: 400,
        inputLowPass: 2200,
        outputQ: 0.7,
        outputGain: 1,
        cabinet(shelf, mid) {
            shelf.setLowShelfPlateau(110, 12);
            mid.setPeaking(2800, 2, 12);
        }
    }
];

/**
 * AMP SIMULATOR (`4B 00`): the distortion with four amp types (input band, output low pass and cabinet EQ).
 * Parameters: 1 drive, 2 amp type (Off, Stack, Combo, Tube), 3 output low pass (1-20 kHz), 4 output level,
 * 10 Dry/Wet, 11 edge.
 * @internal
 */
export class XGAmpSimulator extends XGDriveEffect {
    protected readonly defaults = [
        39, 1, 48, 55, 0, 0, 0, 0, 0, 127, 112, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = {
        1: [0, 3],
        2: [34, 60],
        9: [1, 127]
    } as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }

    protected update() {
        const p = this.parameters;
        const amp = AMP_TYPES[p[1]];
        // An amp type change keeps the filter states, as the MU2000 steps every parameter without a mute or a ramp.
        // A large output low pass drop at the same time (Off at 20 kHz to Tube at 1.1 kHz) can pop by up to 12 dB.
        // The low pass rings out the full-band signal it held for about 5 ms and the new cabinet's boosts lift it.
        // We keep that because amp type changes while playing are rare and a fade needs a second drive section.
        this.updateDrive(p[0], p[3], p[10], p[2], amp);
        amp.cabinet(this.section.shelf, this.section.mid);
    }
}
