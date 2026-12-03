/**
 * The XG reverb types: HALL, ROOM, STAGE, PLATE, their GM2 aliases and the shaped rooms (WHITE ROOM, TUNNEL, CANYON,
 * BASEMENT), all on one program. The input goes through a high pass and a low pass into a pre delay line. The pre
 * delay end, the read at the initial plus the reverb delay, feeds back into the line and goes on through the type's
 * tone and two input density stages into damped lines that decay in the reverb time. Early reflection taps on the pre
 * delay line start after the initial delay. Each side sums its early reflections and one tap of every line, then
 * goes through two output density stages.
 * Unless a comment names another source, the numbers and the structure here come from dumps of the MU2000's reverb
 * programs. The defaults are the values the MU2000 loads with each type, read back from it.
 */
import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import {
    type XGBlock,
    XGMixLaws,
    type XGRoomDecay,
    XGRoomDecays
} from "../enums";
import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { TappedLine } from "../blocks/tapped_line";
import { Diffuser } from "../blocks/diffuser";
import {
    DIFFUSION_SPREAD,
    eqFrequency,
    feedbackGain,
    highDampCorner,
    initialDelay,
    reverbTime,
    roomLine,
    roomReverbTime,
    roomTap,
    XG_GRID_RATE
} from "../conversion";
import { balanceDry, balanceWet } from "../levels";

/**
 * A density stage: its delay in 44.1 kHz samples and its allpass gain.
 */
type Stage = readonly [number, number];

/**
 * A family of reverb types: the lines, the density stages and the early reflections they share. The shaped rooms
 * take their lines from the room dimensions instead. The families' numbers come from dumps of the MU2000's reverb
 * programs.
 */
interface ReverbFamily {
    /**
     * The lengths of the six lines of the reverb block in 44.1 kHz samples (0 for none). The variation and insertion
     * blocks run the first four.
     */
    lines: readonly number[];
    /**
     * The output tap of each line at Diffusion 0, in 44.1 kHz samples.
     */
    taps: readonly number[];
    /**
     * The two input density stages.
     */
    input: readonly [Stage, Stage];
    /**
     * The two output density stages of the left side.
     */
    left: readonly [Stage, Stage];
    /**
     * The two output density stages of the right side.
     */
    right: readonly [Stage, Stage];
    /**
     * A second left tap of one line in the reverb block, deeper than the line is long: the line's index in the family
     * and the tap's delay in 44.1 kHz samples.
     */
    deepLeft?: readonly [number, number];
}

/**
 * The early reflections of a type in the reverb block: up to four taps per side after the initial delay, the same tap
 * times on both sides at Diffusion 0 (above it the even taps reach the right side later, the odd taps the left one),
 * each side with its own gains. The first tap has the same gain on both sides in every set. The variation and
 * insertion blocks have a single tap per side, the left one at the initial delay itself and the right one Diffusion's
 * spread later, with twice the first tap's gain (in the dumps of every family).
 */
interface ReverbEarly {
    /**
     * The taps after the initial delay, in 44.1 kHz samples.
     */
    taps: readonly number[];
    /**
     * Each tap's gain on the left side (0 where it has none).
     */
    left: readonly number[];
    /**
     * Each tap's gain on the right side (0 where it has none).
     */
    right: readonly number[];
}

const HALL: ReverbFamily = {
    lines: [4570, 3920, 3295, 2894, 2254, 4103],
    taps: [3643, 2988, 2369, 1388, 919, 2167],
    input: [
        [1255, 0.658],
        [976, 0.7]
    ],
    left: [
        [829, 0.711],
        [680, 0.709]
    ],
    right: [
        [842, 0.707],
        [694, 0.704]
    ]
};

const ROOM: ReverbFamily = {
    lines: [2645, 2233, 1909, 1657, 1440, 2970],
    taps: [2337, 1939, 1644, 1053, 1175, 2607],
    input: [
        [485, 0.608],
        [603, 0.56]
    ],
    left: [
        [212, 0.622],
        [327, 0.627]
    ],
    right: [
        [224, 0.604],
        [321, 0.632]
    ]
};

const STAGE: ReverbFamily = {
    lines: [3608, 3392, 3221, 2884, 2430, 3934],
    taps: [3216, 2533, 1994, 1391, 718, 3492],
    input: [
        [1466, 0.691],
        [1257, 0.712]
    ],
    left: [
        [825, 0.676],
        [1063, 0.621]
    ],
    right: [
        [847, 0.669],
        [1071, 0.619]
    ]
};

/**
 * PLATE has no fifth line. Its left side reads the fourth line a second time instead, 65.6 ms back (the MU2000 reads
 * the memory where the fifth line would be, which holds the fourth line's past).
 */
const PLATE: ReverbFamily = {
    lines: [2080, 1656, 1206, 1080, 0, 1909],
    taps: [1155, 919, 695, 591, 0, 1103],
    input: [
        [753, 0.57],
        [589, 0.581]
    ],
    left: [
        [253, 0.567],
        [380, 0.633]
    ],
    right: [
        [249, 0.632],
        [385, 0.628]
    ],
    deepLeft: [3, 2895]
};

const HALL_EARLY: ReverbEarly = {
    taps: [677, 1223, 1921, 2711],
    left: [0.15, 0.1335, 0.1275, 0.093],
    right: [0.15, 0.1335, 0.1275, 0.093]
};

const ROOM_EARLY: ReverbEarly = {
    taps: [661, 1223, 1466, 1921],
    left: [0.135, 0.12, 0.0675, 0.117],
    right: [0.135, 0.12, 0.0675, 0.117]
};

/**
 * The third tap, the right side's other reflection, sits at the initial delay itself (before the first tap), so only
 * Diffusion moves it. The dumps and a MU2000 measurement both show it there.
 */
const STAGE_EARLY: ReverbEarly = {
    taps: [617, 749, 0, 0],
    left: [0.096, 0.078, 0, 0],
    right: [0.096, 0, 0.084, 0]
};

const PLATE_EARLY: ReverbEarly = {
    taps: [50, 154, 160, 199],
    left: [0.12, 0.147, 0, 0.096],
    right: [0.12, 0.147, 0.096, 0]
};

const WHITE_ROOM_EARLY: ReverbEarly = {
    taps: [771, 1036, 1609, 1874],
    left: [0.0954, 0, 0.1125, 0],
    right: [0.0954, 0.105, 0, 0.1275]
};

const CANYON_EARLY: ReverbEarly = {
    taps: [2403, 2579, 3373, 3770],
    left: [0.0318, 0.0145, 0.0352, 0.0144],
    right: [0.0318, 0.0312, 0.0129, 0.0394]
};

const BASEMENT_EARLY: ReverbEarly = {
    taps: [1433, 1609, 2403, 2778],
    left: [0.0477, 0.0136, 0.055, 0.0112],
    right: [0.0477, 0.0507, 0.0147, 0.0634]
};

/**
 * The tone of the diffused signal of some types: a first order low shelf (corner in Hz, gain in dB). It is fixed per
 * type, no parameter changes it in the dumps.
 */
type Tone = readonly [number, number];

/**
 * +2 dB below 100 Hz (HALL 2, HALL L, ROOM 1, ROOM M).
 */
const LOW_BOOST_100_HZ: Tone = [100, 2];

/**
 * +2 dB below 200 Hz (ROOM 2, ROOM S).
 */
const LOW_BOOST_200_HZ: Tone = [200, 2];

/**
 * +12 dB below 250 Hz (CANYON).
 */
const LOW_BOOST_250_HZ: Tone = [250, 12];

/**
 * -2 dB below 1 kHz (STAGE 2).
 */
const LOW_CUT_1_KHZ: Tone = [1000, -2];

/**
 * The room of a shaped type (WHITE ROOM, TUNNEL, CANYON, BASEMENT). Both members come from the dumps: the wall
 * from the variation block's line lengths, the decays from the lines' loop gains. The shaped rooms run the ROOM
 * family's density stages and take their lines from the room dimensions.
 */
interface Room {
    /**
     * The dimension of the variation block's fourth line, which gets the Wall Vary: 0 width, 1 height, 2 depth.
     */
    wall: 0 | 1 | 2;
    /**
     * How each dimension (width, height, depth) decays against the reverb time.
     */
    decays: readonly [XGRoomDecay, XGRoomDecay, XGRoomDecay];
}

/**
 * What a type adds to its family and early reflections.
 */
interface ReverbExtras {
    /**
     * The tone of the diffused signal, none if missing.
     */
    tone?: Tone;
    /**
     * The room of a shaped type.
     */
    room?: Room;
}

/**
 * The lines the reverb block runs, the most of any block.
 */
const REVERB_BLOCK_LINES = 6;

/**
 * The lines the variation and insertion blocks run.
 */
const VARIATION_LINES = 4;

/**
 * The longest shaped room line: depth 104 plus Wall Vary 30.
 */
const LONGEST_ROOM_LINE = roomLine(134);

/**
 * The longest initial delay and reverb delay of the reverbs (value 63).
 */
const LONGEST_DELAY = initialDelay(63);

/**
 * The gain of the pre delay end into the diffusion in the variation and insertion blocks, where the reverb block
 * takes the average of its two pre delay lines at unity (a constant of the MU2000's variation reverb program). It is
 * close to sqrt(6 / 4), which would keep the sum of four lines as loud as the reverb block's six.
 */
const VARIATION_PRE_DELAY_GAIN = 1.1875;

/**
 * The gain after the first output stage of each side, also while Density turns that stage off (2 in the reverb
 * block's dumps, 2 - 2^-13 in the variation block's).
 */
const FIRST_OUTPUT_STAGE_GAIN = 2;

/**
 * The input gain of a line that does not decay. A line's input is energy normalized, `sqrt(1 - g^2)` times this for
 * a gain per pass g, so a line that decays slower is not louder (fitted to the MU2000's input gains within 0.5 %).
 */
const LINE_INPUT = 0.2041;

/**
 * The base of the reverb types (the file header has the signal flow). One program serves every type, with two
 * layouts:
 *
 * - The reverb block: each input in its own pre delay line, up to four early reflection taps per side, the average
 *   of both lines' pre delay ends into the diffusion, six lines (PLATE five).
 * - The variation and insertion blocks: the average of both inputs in one pre delay line, a single early reflection
 *   tap per side, the pre delay end times `VARIATION_PRE_DELAY_GAIN` into the diffusion, four lines.
 *
 * Every line decays to -60 dB in the reverb time, its input is energy normalized, and every pass goes through the
 * High Damp low pass. Diffusion spreads the left and right taps, Density switches the stages on (4 all of them, 3
 * without the first input stage, 2 without both, 1 only the second output stages, 0 none).
 * Dry/Wet is the balance law.
 * Parameters: 1 reverb time, 2 diffusion, 3 initial delay, 4 HPF, 5 LPF, 6-9 width, height, depth, wall vary
 * (shaped rooms), 10 Dry/Wet (variation and insertion), 11 reverb delay, 12 density, 13 Er/Rev balance,
 * 14 High Damp, 15 feedback level.
 */
abstract class XGReverbEffect extends XGEffect {
    protected readonly ranges = {
        0: [0, 69],
        1: [0, 10],
        2: [0, 63],
        3: [0, 52],
        4: [34, 60],
        5: [0, 37],
        6: [0, 73],
        7: [0, 104],
        // The Wall Vary stops at 30 on the MU2000 and in the XG specification
        8: [0, 30],
        9: [1, 127],
        10: [0, 63],
        11: [0, 4],
        12: [1, 127],
        13: [1, 10],
        14: [1, 127]
    } as const;
    protected readonly mixLaw = XGMixLaws.balance;
    private readonly family;
    private readonly early;
    private readonly tone;
    private readonly room;
    private readonly highPassLeft;
    private readonly highPassRight;
    private readonly lowPassLeft;
    private readonly lowPassRight;
    private readonly toneFilter;
    /**
     * The pre delay lines. Tap 0 is the pre delay end, which feeds back, the others the early reflections (the
     * variation's mono line has the left and the right one).
     */
    private readonly preLeft;
    private readonly preRight;
    private readonly inputStages;
    private readonly leftStages;
    private readonly rightStages;
    /**
     * The damped lines. Tap 0 is the loop, 1 the left output tap, 2 the right one (and 3 the deep left one).
     */
    private readonly lines;
    /**
     * The line with the deep left tap (its tap 3), if the type has one.
     */
    private readonly deepLine;
    private readonly damping;
    /**
     * Each line's input gain.
     */
    private readonly inputGains;
    /**
     * Each line's index in the family.
     */
    private readonly familyLines;
    /**
     * The early reflection taps' gains on the left side, times the Er/Rev balance.
     */
    private readonly earlyLeft = new Float64Array(4);
    /**
     * The early reflection taps' gains on the right side, times the Er/Rev balance.
     */
    private readonly earlyRight = new Float64Array(4);
    /**
     * The pre delay feedback gain.
     */
    private feedback = 0;
    /**
     * The lines' share of the Er/Rev balance.
     */
    private reverbLevel = 1;

    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock,
        family: ReverbFamily,
        early: ReverbEarly,
        { tone, room }: ReverbExtras = {}
    ) {
        super(sampleRate, memory, block);
        this.family = family;
        this.early = early;
        this.tone = tone;
        this.room = room;
        this.highPassLeft = new FirstOrderFilter(sampleRate);
        this.highPassRight = new FirstOrderFilter(sampleRate);
        this.lowPassLeft = new FirstOrderFilter(sampleRate);
        this.lowPassRight = new FirstOrderFilter(sampleRate);
        this.toneFilter = new FirstOrderFilter(sampleRate);
        // The pre delay end and the early reflections after the longest initial delay, spread by Diffusion
        const longestEarly =
            LONGEST_DELAY + Math.max(...early.taps) + DIFFUSION_SPREAD[10];
        const longestPre = Math.max(2 * LONGEST_DELAY, longestEarly);
        // The pre delay end reads band-limited, as its comb repeats the reverb hundreds of times at full feedback
        // Through the all-pass read its 16 kHz band is then up to 1 dB away from the one at 44.1 kHz
        // The early reflections are each read once, so the all-pass read serves them
        const pre = (taps: number) =>
            new TappedLine(sampleRate, memory, taps, longestPre, {
                bandLimited: [0]
            });
        if (this.variation) {
            this.preLeft = pre(3);
            this.preRight = this.preLeft;
        } else {
            this.preLeft = pre(5);
            this.preRight = pre(5);
        }
        const stage = (s: Stage) => new Diffuser(sampleRate, memory, s[0]);
        this.inputStages = family.input.map((s) => stage(s));
        this.leftStages = family.left.map((s) => stage(s));
        // Sized for the longer of both, as at Diffusion 0 the right stages take the left lengths
        this.rightStages = family.right.map((s, i) =>
            stage([Math.max(s[0], family.left[i][0]), s[1]])
        );
        // The lines this block runs, by their index in the family (PLATE skips its fifth)
        const familyLines = new Array<number>();
        for (
            let k = 0;
            k < (this.variation ? VARIATION_LINES : REVERB_BLOCK_LINES);
            k++
        ) {
            if (room || family.lines[k] > 0) familyLines.push(k);
        }
        this.familyLines = Int32Array.from(familyLines);
        const deep = this.variation ? undefined : family.deepLeft;
        this.lines = familyLines.map((k) =>
            deep?.[0] === k
                ? new TappedLine(sampleRate, memory, 4, deep[1])
                : new TappedLine(
                      sampleRate,
                      memory,
                      3,
                      room ? LONGEST_ROOM_LINE : family.lines[k]
                  )
        );
        this.deepLine = deep
            ? this.lines[familyLines.indexOf(deep[0])]
            : undefined;
        this.damping = familyLines.map(() => new FirstOrderFilter(sampleRate));
        this.inputGains = new Float64Array(familyLines.length);
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        if (this.variation) {
            this.renderMono(
                inputLeft,
                inputRight,
                outputLeft,
                outputRight,
                sampleCount
            );
        } else {
            this.renderStereo(
                inputLeft,
                inputRight,
                outputLeft,
                outputRight,
                sampleCount
            );
        }
    }

    public clear() {
        this.highPassLeft.clear();
        this.highPassRight.clear();
        this.lowPassLeft.clear();
        this.lowPassRight.clear();
        this.toneFilter.clear();
        this.preLeft.clear();
        this.preRight.clear();
        for (const s of this.inputStages) s.clear();
        for (const s of this.leftStages) s.clear();
        for (const s of this.rightStages) s.clear();
        for (const l of this.lines) l.clear();
        for (const d of this.damping) d.clear();
    }

    protected update() {
        const p = this.parameters;
        const { family, early, room } = this;
        this.highPassLeft.setHighPass(eqFrequency(p[3]));
        this.highPassRight.setHighPass(eqFrequency(p[3]));
        this.lowPassLeft.setLowPass(eqFrequency(p[4]));
        this.lowPassRight.setLowPass(eqFrequency(p[4]));
        if (this.tone) {
            this.toneFilter.setLowShelfPlateau(this.tone[0], this.tone[1]);
        } else {
            this.toneFilter.setOff();
        }
        const spread = DIFFUSION_SPREAD[p[1]];
        const initial = initialDelay(p[2]);
        const pre = initial + initialDelay(p[10]);
        this.feedback = feedbackGain(p[14]);
        const earlyLevel = balanceDry(p[12]);
        this.reverbLevel = balanceWet(p[12]);
        this.preLeft.setTap(0, pre);
        if (this.variation) {
            this.preLeft.setTap(1, initial);
            this.preLeft.setTap(2, initial + spread);
            // The single tap has twice the gain of the first tap, which is the same on both sides
            const single = 2 * early.left[0] * earlyLevel;
            this.earlyLeft[0] = single;
            this.earlyRight[0] = single;
        } else {
            this.preRight.setTap(0, pre);
            for (let t = 0; t < 4; t++) {
                // Even taps reach the right side later, odd taps the left one
                const odd = (t & 1) === 1;
                this.preLeft.setTap(
                    t + 1,
                    initial + early.taps[t] + (odd ? spread : 0)
                );
                this.preRight.setTap(
                    t + 1,
                    initial + early.taps[t] + (odd ? 0 : spread)
                );
                this.earlyLeft[t] = early.left[t] * earlyLevel;
                this.earlyRight[t] = early.right[t] * earlyLevel;
            }
        }
        // Density: 4 all stages, 3 without the first input stage, 2 without both input stages,
        // 1 only the second output stages, 0 none
        const density = p[11];
        for (let i = 0; i < 2; i++) {
            const input = family.input[i];
            const left = family.left[i];
            const right = family.right[i];
            this.inputStages[i].set(input[0], input[1], density >= 4 - i);
            this.leftStages[i].set(left[0], left[1], density >= 2 - i);
            // At Diffusion 0 the right stages take the left lengths
            this.rightStages[i].set(
                spread === 0 ? left[0] : right[0],
                right[1],
                density >= 2 - i
            );
        }
        // The lines
        const damp = highDampCorner(p[13], this.sampleRate);
        for (let i = 0; i < this.lines.length; i++) {
            const k = this.familyLines[i];
            let length: number;
            let tap: number;
            let time: number;
            if (room) {
                const dimension = this.roomDimension(k);
                // The reverb block adds the Wall Vary to the second line of every dimension
                // The variation adds it only to its fourth line
                const wall = this.variation ? k === 3 : (k & 1) === 1;
                const size = p[5 + dimension] + (wall ? p[8] : 0);
                length = roomLine(size);
                tap = roomTap(size);
                time = roomReverbTime(p[0], room.decays[dimension]);
            } else {
                length = family.lines[k];
                tap = family.taps[k];
                time = reverbTime(p[0]);
            }
            // The gain per pass at DC, so the line decays by 60 dB in the reverb time
            const gain = 10 ** ((-3 * (length / XG_GRID_RATE)) / time);
            this.inputGains[i] =
                LINE_INPUT * Math.sqrt(Math.max(0, 1 - gain * gain));
            // The damping low pass carries the gain per pass as its DC gain
            this.damping[i].setLowPass(damp, gain);
            const line = this.lines[i];
            line.setTap(0, length);
            // Diffusion takes the left tap of odd lines and the right tap of even lines earlier
            const odd = (k & 1) === 1;
            line.setTap(1, odd ? tap - spread : tap);
            line.setTap(2, odd ? tap : tap - spread);
            if (line === this.deepLine) line.setTap(3, family.deepLeft![1]);
        }
    }

    /**
     * The reverb block runs two lines per dimension (0-1 width, 2-3 height, 4-5 depth), with the Wall Vary on the
     * second of each. The variation block runs one line per dimension (0-2) and a fourth on `room.wall`, which gets
     * the Wall Vary.
     * @param line A line of a shaped room by its family index.
     * @returns Its room dimension: 0 width, 1 height, 2 depth.
     */
    private roomDimension(line: number) {
        if (!this.variation) return Math.floor(line / 2) as 0 | 1 | 2;
        return line === 3 ? this.room!.wall : (line as 0 | 1 | 2);
    }

    /**
     * The reverb block: stereo pre delays and early reflections, up to six lines.
     */
    private renderStereo(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const {
            preLeft,
            preRight,
            lines,
            damping,
            inputGains,
            earlyLeft,
            earlyRight,
            feedback,
            deepLine
        } = this;
        const [stage1, stage2] = this.inputStages;
        const [left1, left2] = this.leftStages;
        const [right1, right2] = this.rightStages;
        const preLeftTaps = preLeft.output;
        const preRightTaps = preRight.output;
        const level = this.reverbLevel;
        const count = lines.length;
        for (let i = 0; i < sampleCount; i++) {
            const l = this.lowPassLeft.process(
                this.highPassLeft.process(inputLeft[i])
            );
            const r = this.lowPassRight.process(
                this.highPassRight.process(inputRight[i])
            );
            preLeft.read();
            preRight.read();
            preLeft.write(l + feedback * preLeftTaps[0]);
            preRight.write(r + feedback * preRightTaps[0]);
            const diffused = stage2.process(
                stage1.process(
                    this.toneFilter.process(
                        0.5 * (preLeftTaps[0] + preRightTaps[0])
                    )
                )
            );
            let sumLeft = 0;
            let sumRight = 0;
            for (let k = 0; k < count; k++) {
                const line = lines[k];
                line.read();
                const lineTaps = line.output;
                line.write(
                    inputGains[k] * diffused + damping[k].process(lineTaps[0])
                );
                sumLeft += lineTaps[1];
                sumRight += lineTaps[2];
            }
            if (deepLine !== undefined) sumLeft += deepLine.output[3];
            const wetLeft =
                earlyLeft[0] * preLeftTaps[1] +
                earlyLeft[1] * preLeftTaps[2] +
                earlyLeft[2] * preLeftTaps[3] +
                earlyLeft[3] * preLeftTaps[4] +
                level * sumLeft;
            const wetRight =
                earlyRight[0] * preRightTaps[1] +
                earlyRight[1] * preRightTaps[2] +
                earlyRight[2] * preRightTaps[3] +
                earlyRight[3] * preRightTaps[4] +
                level * sumRight;
            // The reverb block runs only in the system connection, so there is no dry signal
            outputLeft[i] = left2.process(
                FIRST_OUTPUT_STAGE_GAIN * left1.process(wetLeft)
            );
            outputRight[i] = right2.process(
                FIRST_OUTPUT_STAGE_GAIN * right1.process(wetRight)
            );
        }
    }

    /**
     * The variation and insertion blocks: one pre delay line for the average of both inputs, four lines.
     */
    private renderMono(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { preLeft, lines, damping, inputGains, feedback, dry, wet } =
            this;
        const [stage1, stage2] = this.inputStages;
        const [left1, left2] = this.leftStages;
        const [right1, right2] = this.rightStages;
        const preTaps = preLeft.output;
        const level = this.reverbLevel;
        const earlyLeft = this.earlyLeft[0];
        const earlyRight = this.earlyRight[0];
        const count = lines.length;
        for (let i = 0; i < sampleCount; i++) {
            const input = this.lowPassLeft.process(
                this.highPassLeft.process(0.5 * (inputLeft[i] + inputRight[i]))
            );
            preLeft.read();
            preLeft.write(input + feedback * preTaps[0]);
            const diffused = stage2.process(
                stage1.process(
                    this.toneFilter.process(
                        VARIATION_PRE_DELAY_GAIN * preTaps[0]
                    )
                )
            );
            let sumLeft = 0;
            let sumRight = 0;
            for (let k = 0; k < count; k++) {
                const line = lines[k];
                line.read();
                const lineTaps = line.output;
                line.write(
                    inputGains[k] * diffused + damping[k].process(lineTaps[0])
                );
                sumLeft += lineTaps[1];
                sumRight += lineTaps[2];
            }
            const wetLeft = left2.process(
                FIRST_OUTPUT_STAGE_GAIN *
                    left1.process(earlyLeft * preTaps[1] + level * sumLeft)
            );
            const wetRight = right2.process(
                FIRST_OUTPUT_STAGE_GAIN *
                    right1.process(earlyRight * preTaps[2] + level * sumRight)
            );
            outputLeft[i] = inputLeft[i] * dry + wetLeft * wet;
            outputRight[i] = inputRight[i] * dry + wetRight * wet;
        }
    }
}

/**
 * HALL 1 (`01 00`).
 * @internal
 */
export class XGHall1 extends XGReverbEffect {
    protected readonly defaults = [
        18, 10, 8, 13, 49, 0, 0, 0, 0, 40, 0, 4, 50, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, HALL, HALL_EARLY);
        this.reset();
    }
}

/**
 * HALL 2 (`01 01`). A low shelf of +2 dB below 100 Hz on the diffused signal.
 * @internal
 */
export class XGHall2 extends XGReverbEffect {
    protected readonly defaults = [
        25, 10, 28, 6, 46, 0, 0, 0, 0, 40, 13, 3, 74, 7, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, HALL, HALL_EARLY, {
            tone: LOW_BOOST_100_HZ
        });
        this.reset();
    }
}

/**
 * HALL M (`01 06`). The GM2 alias of HALL 1.
 * @internal
 */
export class XGHallM extends XGReverbEffect {
    protected readonly defaults = [
        18, 10, 8, 13, 49, 0, 0, 0, 0, 40, 0, 4, 50, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, HALL, HALL_EARLY);
        this.reset();
    }
}

/**
 * HALL L (`01 07`). The GM2 alias of HALL 2, with its own reverb time.
 * @internal
 */
export class XGHallL extends XGReverbEffect {
    protected readonly defaults = [
        18, 10, 28, 6, 46, 0, 0, 0, 0, 40, 13, 3, 74, 7, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, HALL, HALL_EARLY, {
            tone: LOW_BOOST_100_HZ
        });
        this.reset();
    }
}

/**
 * ROOM 1 (`02 00`). A low shelf of +2 dB below 100 Hz on the diffused signal.
 * @internal
 */
export class XGRoom1 extends XGReverbEffect {
    protected readonly defaults = [
        5, 10, 16, 4, 49, 0, 0, 0, 0, 40, 5, 3, 64, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY, {
            tone: LOW_BOOST_100_HZ
        });
        this.reset();
    }
}

/**
 * ROOM 2 (`02 01`). A low shelf of +2 dB below 200 Hz on the diffused signal.
 * @internal
 */
export class XGRoom2 extends XGReverbEffect {
    protected readonly defaults = [
        12, 10, 5, 4, 38, 0, 0, 0, 0, 40, 0, 4, 50, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY, {
            tone: LOW_BOOST_200_HZ
        });
        this.reset();
    }
}

/**
 * ROOM 3 (`02 02`).
 * @internal
 */
export class XGRoom3 extends XGReverbEffect {
    protected readonly defaults = [
        9, 10, 47, 5, 36, 0, 0, 0, 0, 40, 0, 4, 60, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY);
        this.reset();
    }
}

/**
 * ROOM S (`02 05`). The GM2 alias of ROOM 2, with its own reverb time.
 * @internal
 */
export class XGRoomS extends XGReverbEffect {
    protected readonly defaults = [
        11, 10, 5, 4, 38, 0, 0, 0, 0, 40, 0, 4, 50, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY, {
            tone: LOW_BOOST_200_HZ
        });
        this.reset();
    }
}

/**
 * ROOM M (`02 06`). The GM2 alias of ROOM 1, with its own reverb time.
 * @internal
 */
export class XGRoomM extends XGReverbEffect {
    protected readonly defaults = [
        13, 10, 16, 4, 49, 0, 0, 0, 0, 40, 5, 3, 64, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY, {
            tone: LOW_BOOST_100_HZ
        });
        this.reset();
    }
}

/**
 * ROOM L (`02 07`). The GM2 alias of ROOM 3, with its own reverb time.
 * @internal
 */
export class XGRoomL extends XGReverbEffect {
    protected readonly defaults = [
        15, 10, 47, 5, 36, 0, 0, 0, 0, 40, 0, 4, 60, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, ROOM_EARLY);
        this.reset();
    }
}

/**
 * STAGE 1 (`03 00`).
 * @internal
 */
export class XGStage1 extends XGReverbEffect {
    protected readonly defaults = [
        19, 10, 16, 7, 54, 0, 0, 0, 0, 40, 0, 3, 64, 6, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, STAGE, STAGE_EARLY);
        this.reset();
    }
}

/**
 * STAGE 2 (`03 01`). A low shelf of -2 dB below 1 kHz on the diffused signal.
 * @internal
 */
export class XGStage2 extends XGReverbEffect {
    protected readonly defaults = [
        11, 10, 16, 7, 51, 0, 0, 0, 0, 40, 2, 2, 64, 6, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, STAGE, STAGE_EARLY, {
            tone: LOW_CUT_1_KHZ
        });
        this.reset();
    }
}

/**
 * PLATE (`04 00`).
 * @internal
 */
export class XGPlate extends XGReverbEffect {
    protected readonly defaults = [
        25, 10, 6, 8, 49, 0, 0, 0, 0, 40, 2, 3, 64, 5, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, PLATE, PLATE_EARLY);
        this.reset();
    }
}

/**
 * GM PLATE (`04 07`). The GM2 alias of PLATE, with its own reverb time.
 * @internal
 */
export class XGGMPlate extends XGReverbEffect {
    protected readonly defaults = [
        13, 10, 6, 8, 49, 0, 0, 0, 0, 40, 2, 3, 64, 5, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, PLATE, PLATE_EARLY);
        this.reset();
    }
}

/**
 * WHITE ROOM (`10 00`). A shaped room: the depth decays longer, the Wall Vary goes on the height in the variation
 * block.
 * @internal
 */
export class XGWhiteRoom extends XGReverbEffect {
    protected readonly defaults = [
        9, 5, 11, 0, 46, 30, 50, 70, 7, 40, 34, 4, 64, 7, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, WHITE_ROOM_EARLY, {
            room: {
                wall: 1,
                decays: [
                    XGRoomDecays.even,
                    XGRoomDecays.even,
                    XGRoomDecays.longer
                ]
            }
        });
        this.reset();
    }
}

/**
 * TUNNEL (`11 00`). A shaped room: the Wall Vary goes on the depth in the variation block. Its early reflections are
 * WHITE ROOM's (the same in the dumps).
 * @internal
 */
export class XGTunnel extends XGReverbEffect {
    protected readonly defaults = [
        48, 6, 19, 0, 44, 33, 52, 70, 16, 40, 20, 4, 64, 7, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, WHITE_ROOM_EARLY, {
            room: {
                wall: 2,
                decays: [
                    XGRoomDecays.even,
                    XGRoomDecays.even,
                    XGRoomDecays.even
                ]
            }
        });
        this.reset();
    }
}

/**
 * CANYON (`12 00`). A shaped room the MU2000 has and the S-YXG50 does not: late, weak reflections, a low shelf of
 * +12 dB below 250 Hz on the diffused signal, the width decays longer, the Wall Vary goes on the width in the
 * variation block.
 * @internal
 */
export class XGCanyon extends XGReverbEffect {
    protected readonly defaults = [
        59, 6, 63, 0, 45, 34, 62, 91, 13, 40, 25, 4, 64, 4, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, CANYON_EARLY, {
            tone: LOW_BOOST_250_HZ,
            room: {
                wall: 0,
                decays: [
                    XGRoomDecays.longer,
                    XGRoomDecays.even,
                    XGRoomDecays.even
                ]
            }
        });
        this.reset();
    }
}

/**
 * BASEMENT (`13 00`). A shaped room: the width decays shorter, the depth longer, the Wall Vary goes on the height in
 * the variation block.
 * @internal
 */
export class XGBasement extends XGReverbEffect {
    protected readonly defaults = [
        3, 6, 3, 0, 34, 26, 29, 59, 15, 40, 32, 4, 64, 8, 64, 0
    ] as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, ROOM, BASEMENT_EARLY, {
            room: {
                wall: 1,
                decays: [
                    XGRoomDecays.shorter,
                    XGRoomDecays.even,
                    XGRoomDecays.longer
                ]
            }
        });
        this.reset();
    }
}
