/**
 * The early reflection program, which the MU2000 runs for EARLY REF 1/2, GATE REVERB, REVERSE GATE and KARAOKE 1-3.
 * The average of both inputs goes through a high pass and a low pass, two input density stages and into a reflection
 * line. In the early reflections and gate reverbs the line holds a pattern of reflections (`PATTERNS`), which sum into
 * a left and a right group. Each side hears its own group and the other one a short cross delay later, then an output
 * density stage. The last reflection feeds back through the High Damp low pass. The karaoke types read a single echo
 * from the line instead (`XGKaraokeEffect`).
 */
import { XGEffect } from "../xg_effect";
import type { DelayMemory } from "../../../../dsp/delay_memory";
import { type XGBlock, XGMixLaws } from "../enums";
import {
    FirstOrderFilter,
    prototypeCorner
} from "../../../../dsp/first_order_filter";
import { TappedLine } from "../blocks/tapped_line";
import { Diffuser } from "../blocks/diffuser";
import {
    CROSS_DELAYS,
    eqFrequency,
    feedbackGain,
    highDampCorner,
    initialDelay,
    karaokeDelay,
    LIVENESS_SHIFTS,
    reflectionGain,
    roomScaled,
    XG_GRID_RATE
} from "../conversion";

/**
 * A reflection pattern: pairs of the delay at room size 1.0 (44.1 kHz samples) and the level index, which
 * `reflectionGain` turns into a gain after the liveness shift (255, the strongest, gives about -6 dB, lower indexes
 * fall off along the reverb decay curve, a negative index inverts the reflection). Even reflections go to the left,
 * odd ones to the right, the last one feeds back. The MU2000 has 18 per pattern (15 in GATE REVERB's), the S-YXG50
 * the first 14 (the last 14 of the reverse ones). The patterns come from dumps of the MU2000's reflection program.
 */
type Pattern = readonly number[];

/**
 * The reflection patterns by index: EARLY REF 1/2 use 0-5, GATE REVERB 6-7 and REVERSE GATE 8-9, and parameter 1
 * picks one of the type's patterns.
 */
const PATTERNS: readonly Pattern[] = [
    // 0: S-H (small hall)
    [
        0, 255, 48, 122, 79, 93, 114, 83, 242, -95, 269, 68, 295, 63, 374, 100,
        467, -83, 515, 70, 621, -60, 696, 79, 776, 68, 886, 59, 1001, -62, 1164,
        58, 1252, 56, 1358, -53
    ],
    // 1: L-H (large hall)
    [
        0, 255, 97, 132, 202, 108, 321, -100, 485, 92, 696, -88, 868, -84, 1071,
        78, 1190, -74, 1415, 70, 1631, 66, 1971, 64, 2138, -60, 2257, 62, 2478,
        60, 2659, 58, 2989, 56, 3400, 54
    ],
    // 2: Random
    [
        0, 255, 463, 112, 727, 92, 1124, -116, 1345, 78, 1653, 84, 1900, -72,
        2204, -88, 2456, -64, 2756, -70, 3214, -78, 3519, 70, 3752, 60, 3924,
        56, 4136, -60, 4506, -62, 4775, 56, 4978, 52
    ],
    // 3: Reverse
    [
        335, 16, 745, -18, 1049, -19, 1248, -22, 1494, 24, 1741, 26, 1869, -28,
        2006, -30, 2152, 34, 2301, 38, 2496, 42, 2610, -48, 2690, 50, 2844, 56,
        2994, 65, 3095, -93, 3206, 63, 3394, 255
    ],
    // 4: Plate
    [
        17, 48, 26, 53, 44, 52, 61, 57, 74, 58, 88, 56, 97, 66, 132, 69, 149,
        72, 167, 80, 185, 78, 220, 88, 238, 99, 269, 103, 313, 123, 343, 140,
        383, 255, 406, 122
    ],
    // 5: Spring
    [
        66, 22, 198, 24, 427, -30, 489, 38, 608, 42, 749, 48, 842, -56, 1014,
        68, 1106, 60, 1230, -72, 1384, 78, 1499, 117, 1622, 126, 1777, 255,
        1878, 114, 1997, 90, 2134, -68, 2259, -66
    ],
    // 6: Gate A
    [
        0, 255, 463, 112, 727, 92, 1124, -116, 1345, 78, 1653, 84, 1900, -72,
        2204, -88, 2456, -64, 2756, -70, 3214, -78, 3519, 70, 3752, 60, 3924,
        56, 4136, -60
    ],
    // 7: Gate B
    [
        0, 255, 463, 112, 727, 92, 1124, -116, 1345, 78, 1653, 84, 1900, -72,
        2204, -88, 2456, -64, 2756, -70, 3214, -78, 3519, 80, 3752, 68, 3924,
        98, 4136, -77
    ],
    // 8: Reverse gate A
    [
        262, 13, 325, -14, 613, -15, 682, -17, 910, 18, 1178, 20, 1348, -22,
        1444, -24, 1656, 26, 1962, 28, 2127, 31, 2270, -34, 2488, 37, 2663, 41,
        2844, 46, 3056, -51, 3299, 58, 3741, 255
    ],
    // 9: Reverse gate B
    [
        335, 15, 745, -17, 1049, -18, 1248, -20, 1494, 23, 1741, 25, 1869, -27,
        2006, -29, 2152, 33, 2301, 36, 2496, 40, 2610, -46, 2690, 47, 2844, 53,
        2994, 60, 3095, -81, 3206, 79, 3394, 105
    ]
];

/**
 * The most reflections of a pattern.
 */
const REFLECTIONS = 18;

/**
 * A set of density stages: the two input stages and the left and right output stages, each its delay in 44.1 kHz
 * samples and its allpass gain. The sets come from dumps of the MU2000's reflection program. Some of their stages
 * are the reverbs' too (KARAOKE's are ROOM's input and left output stages, the plate set has three of PLATE's output
 * stages), as the MU2000's programs reuse them. We keep a table per set as the dumps have it, so a new measurement of
 * one program does not move the other.
 */
type StageSet = readonly (readonly [number, number])[];

const STAGES_PLATE: StageSet = [
    [864, 0.54],
    [253, 0.567],
    [380, 0.633],
    [385, 0.628]
];
const STAGES_LARGE: StageSet = [
    [864, 0.54],
    [935, 0.613],
    [626, 0.721],
    [630, 0.719]
];
const STAGES_SMALL: StageSet = [
    [253, 0.567],
    [485, 0.57],
    [308, 0.584],
    [315, 0.559]
];
const STAGES_KARAOKE: StageSet = [
    [485, 0.608],
    [603, 0.56],
    [212, 0.622],
    [327, 0.627]
];

/**
 * The stage set of each pattern, in the order of `PATTERNS`.
 */
const ER_STAGES = [
    STAGES_SMALL, // S-H
    STAGES_LARGE, // L-H
    STAGES_PLATE, // Random
    STAGES_SMALL, // Reverse
    STAGES_PLATE, // Plate
    STAGES_PLATE, // Spring
    STAGES_PLATE, // Gate A
    STAGES_PLATE, // Gate B
    STAGES_PLATE, // Reverse gate A
    STAGES_PLATE // Reverse gate B
] as const;

/**
 * The longest density stage of any set. Every stage is sized for it, as the pattern (parameter 1) moves EARLY REF 1
 * and 2 between the sets.
 */
const LONGEST_STAGE = Math.max(
    ...[STAGES_PLATE, STAGES_LARGE, STAGES_SMALL, STAGES_KARAOKE].flatMap(
        (set) => set.map((s) => s[0])
    )
);

/**
 * The longest reflection: the longest delay of any pattern (the Random one's last) at room size 7.0 after the longest
 * initial delay.
 */
const LONGEST_REFLECTION =
    initialDelay(127) +
    roomScaled(
        Math.max(
            ...PATTERNS.flatMap((pattern) =>
                pattern.filter((_, i) => i % 2 === 0)
            )
        ),
        44
    );

/**
 * The longest cross delay between the reflection groups.
 */
const LONGEST_CROSS = CROSS_DELAYS[10];

/**
 * The MU2000's reflection program puts its wet signal out one 44.1 kHz sample after the dry one (it reads the
 * previous sample's stage output). The output taps carry that sample, the feedback reads the line without it.
 */
const WET_LAG = 1;

/**
 * The base of the early reflection program, shared by the early reflections, the gate reverbs and the karaoke
 * types: the input filters, the density stages, the reflection line and its feedback low pass. Dry/Wet is the
 * balance law.
 */
abstract class XGReflectionProgram extends XGEffect {
    protected readonly mixLaw = XGMixLaws.balance;
    protected readonly highPass;
    protected readonly lowPass;
    protected readonly inputStage1;
    protected readonly inputStage2;
    protected readonly outputStageLeft;
    protected readonly outputStageRight;
    protected readonly damping;
    /**
     * The reflection line: tap 0 feeds back, the others are the output taps (with the wet lag).
     */
    protected readonly line;

    /**
     * @param sampleRate The host rate, in Hertz.
     * @param memory The block's shared delay memory.
     * @param block The block the type runs in.
     * @param taps The taps of the reflection line.
     * @param longest Its longest tap, in 44.1 kHz samples.
     * @param bandLimited Whether the reflection line and the stages read band-limited.
     */
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock,
        taps: number,
        longest: number,
        bandLimited: boolean
    ) {
        super(sampleRate, memory, block);
        this.highPass = new FirstOrderFilter(sampleRate);
        this.lowPass = new FirstOrderFilter(sampleRate);
        const stage = () =>
            new Diffuser(sampleRate, memory, LONGEST_STAGE, bandLimited);
        this.inputStage1 = stage();
        this.inputStage2 = stage();
        this.outputStageLeft = stage();
        this.outputStageRight = stage();
        this.damping = new FirstOrderFilter(sampleRate);
        this.line = new TappedLine(sampleRate, memory, taps, longest, {
            bandLimited
        });
    }

    public clear() {
        this.highPass.clear();
        this.lowPass.clear();
        this.inputStage1.clear();
        this.inputStage2.clear();
        this.outputStageLeft.clear();
        this.outputStageRight.clear();
        this.damping.clear();
        this.line.clear();
    }

    /**
     * Sets the filters and the stages shared by every type.
     * @param highPass The HPF parameter.
     * @param lowPass The LPF parameter.
     * @param stages The type's stages.
     * @param density 0-3: 3 all stages, 2 without the first input stage, 1 only the output stages, 0 none.
     * @param sameOutputDelays Whether the right output stage takes the left one's delay (Diffusion 0 in the early
     * reflections).
     */
    protected updateCommon(
        highPass: number,
        lowPass: number,
        stages: StageSet,
        density: number,
        sameOutputDelays: boolean
    ) {
        this.highPass.setHighPass(eqFrequency(highPass));
        this.lowPass.setLowPass(eqFrequency(lowPass));
        this.inputStage1.set(stages[0][0], stages[0][1], density >= 3);
        this.inputStage2.set(stages[1][0], stages[1][1], density >= 2);
        this.outputStageLeft.set(stages[2][0], stages[2][1], density >= 1);
        this.outputStageRight.set(
            sameOutputDelays ? stages[2][0] : stages[3][0],
            stages[3][1],
            density >= 1
        );
    }
}

/**
 * The base of EARLY REF 1/2, GATE REVERB and REVERSE GATE: a pattern of reflections scaled by the room size after
 * the initial delay, its gains set by the liveness.
 * Parameters: 1 type (pattern), 2 room size (0.1-7.0), 3 diffusion (the delay between the groups), 4 initial delay
 * (up to 200 ms), 5 feedback level, 6 HPF, 7 LPF, 10 Dry/Wet, 11 liveness, 12 density, 13 High Damp of the feedback.
 */
abstract class XGEarlyReflectionEffect extends XGReflectionProgram {
    /**
     * The index in `PATTERNS` of the type's pattern 0.
     */
    private readonly patternOffset;
    /**
     * Each reflection's gain (0 past the pattern's end).
     */
    private readonly gains = new Float64Array(REFLECTIONS);
    /**
     * The left group delayed for the right side and the right group for the left side.
     */
    private readonly crossLeft;
    private readonly crossRight;
    /**
     * How many reflections the pattern has (GATE REVERB's have fewer than the most).
     */
    private reflectionCount = REFLECTIONS;
    private feedback = 0;

    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock,
        patternOffset: number
    ) {
        // The last reflection without the wet lag for the feedback, then the reflections, read band-limited
        // Small rooms put them a few samples apart, where they add up coherently
        // The all-pass read's phase drift in the top octave would move a group's level there (up to 3 dB at 48 kHz)
        // The stages read band-limited too, as the reflections show their echoes one by one
        super(
            sampleRate,
            memory,
            block,
            REFLECTIONS + 1,
            LONGEST_REFLECTION + WET_LAG,
            true
        );
        this.patternOffset = patternOffset;
        // The cross delays add each group to the other one's, band-limited like the reflections
        this.crossLeft = new TappedLine(sampleRate, memory, 1, LONGEST_CROSS, {
            bandLimited: true
        });
        this.crossRight = new TappedLine(sampleRate, memory, 1, LONGEST_CROSS, {
            bandLimited: true
        });
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { line, gains, crossLeft, crossRight, dry, wet } = this;
        const { feedback, reflectionCount } = this;
        const taps = line.output;
        const delayedLeft = crossLeft.output;
        const delayedRight = crossRight.output;
        for (let i = 0; i < sampleCount; i++) {
            const x = this.inputStage2.process(
                this.inputStage1.process(
                    this.lowPass.process(
                        this.highPass.process(
                            0.5 * (inputLeft[i] + inputRight[i])
                        )
                    )
                )
            );
            line.read();
            line.write(x + feedback * this.damping.process(taps[0]));
            let left = 0;
            let right = 0;
            // Tap k + 1 holds reflection k, tap 0 is the feedback
            for (let k = 0; k < reflectionCount; k += 2) {
                left += gains[k] * taps[k + 1];
                right += gains[k + 1] * taps[k + 2];
            }
            crossLeft.read();
            crossRight.read();
            crossLeft.write(left);
            crossRight.write(right);
            outputLeft[i] =
                inputLeft[i] * dry +
                this.outputStageLeft.process(left + delayedRight[0]) * wet;
            outputRight[i] =
                inputRight[i] * dry +
                this.outputStageRight.process(right + delayedLeft[0]) * wet;
        }
    }

    public clear() {
        super.clear();
        this.crossLeft.clear();
        this.crossRight.clear();
    }

    protected update() {
        const p = this.parameters;
        const patternIndex = this.patternOffset + p[0];
        const pattern = PATTERNS[patternIndex];
        const initial = initialDelay(p[3]);
        const shift = LIVENESS_SHIFTS[p[10]];
        const count = pattern.length / 2;
        const last = initial + roomScaled(pattern[2 * count - 2], p[1]);
        this.reflectionCount = count;
        // The missing reflections of a GATE REVERB pattern are not read, their gains are 0
        this.line.setReadCount(1 + count);
        this.gains.fill(0);
        for (let k = 0; k < count; k++) {
            const level = pattern[2 * k + 1];
            this.line.setTap(
                k + 1,
                initial + roomScaled(pattern[2 * k], p[1]) + WET_LAG
            );
            this.gains[k] =
                Math.sign(level) * reflectionGain(Math.abs(level) + shift);
        }
        this.line.setTap(0, last);
        this.crossLeft.setTap(0, CROSS_DELAYS[p[2]]);
        this.crossRight.setTap(0, CROSS_DELAYS[p[2]]);
        this.feedback = feedbackGain(p[4]);
        this.damping.setLowPass(highDampCorner(p[12], this.sampleRate));
        this.updateCommon(
            p[5],
            p[6],
            ER_STAGES[patternIndex],
            p[11],
            p[2] === 0
        );
    }
}

/**
 * The ranges of the early reflection types (EARLY REF 1/2 have six patterns, the gates two).
 */
const ER_RANGES = {
    0: [0, 5],
    1: [0, 44],
    2: [0, 10],
    4: [1, 127],
    5: [0, 52],
    6: [34, 60],
    9: [1, 127],
    10: [0, 10],
    11: [0, 3],
    12: [1, 10]
} as const;

const GATE_RANGES = { ...ER_RANGES, 0: [0, 1] } as const;

/**
 * EARLY REF 1 (`09 00`): the early reflections of a room without its reverb, six patterns (S-H, L-H, Random,
 * Reverse, Plate, Spring).
 * @internal
 */
export class XGEarlyReflection1 extends XGEarlyReflectionEffect {
    protected readonly defaults = [
        0, 19, 5, 16, 64, 0, 46, 0, 0, 32, 5, 0, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = ER_RANGES;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, 0);
        this.reset();
    }
}

/**
 * EARLY REF 2 (`09 01`): EARLY REF 1 with other defaults.
 * @internal
 */
export class XGEarlyReflection2 extends XGEarlyReflectionEffect {
    protected readonly defaults = [
        2, 7, 10, 16, 64, 3, 46, 0, 0, 32, 5, 2, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = ER_RANGES;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, 0);
        this.reset();
    }
}

/**
 * GATE REVERB (`0A 00`): a flat burst of 15 reflections that stops at once, two patterns.
 * @internal
 */
export class XGGateReverb extends XGEarlyReflectionEffect {
    protected readonly defaults = [
        0, 15, 6, 2, 64, 0, 44, 0, 0, 32, 4, 3, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = GATE_RANGES;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, 6);
        this.reset();
    }
}

/**
 * REVERSE GATE (`0B 00`): a burst that rises to its last reflection, two patterns.
 * @internal
 */
export class XGReverseGate extends XGEarlyReflectionEffect {
    protected readonly defaults = [
        1, 19, 8, 3, 64, 0, 47, 0, 0, 32, 6, 3, 10, 0, 0, 0
    ] as const;
    protected readonly ranges = GATE_RANGES;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block, 8);
        this.reset();
    }
}

/**
 * The longest karaoke echo (400 ms).
 */
const LONGEST_ECHO = karaokeDelay(127);

/**
 * The ranges of the karaoke types. Parameter 11 is the hidden density, fixed by the type.
 */
const KARAOKE_RANGES = {
    1: [1, 127],
    2: [0, 52],
    3: [34, 60],
    9: [1, 127]
} as const;

/**
 * The base of KARAOKE 1-3: the reflection program with a single echo at half level on both sides, fed back
 * through a fixed low pass at 11.025 kHz (the average of two 44.1 kHz samples), both from the dump of the MU2000's
 * reflection program. The hidden density (parameter 11) is fixed by the type: KARAOKE 1 spreads the echo with the
 * second input stage and both output stages, KARAOKE 2 only with the output stages, KARAOKE 3 not at all.
 * Parameters: 1 delay time (0.1-400 ms), 2 feedback level, 3 HPF, 4 LPF, 10 Dry/Wet.
 */
abstract class XGKaraokeEffect extends XGReflectionProgram {
    protected constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        // The echo for the feedback, then the same with the wet lag for the output
        super(sampleRate, memory, block, 2, LONGEST_ECHO + WET_LAG, false);
    }

    protected render(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        sampleCount: number
    ) {
        const { line, dry, wet } = this;
        const echo = line.output;
        for (let i = 0; i < sampleCount; i++) {
            const x = this.inputStage2.process(
                this.inputStage1.process(
                    this.lowPass.process(
                        this.highPass.process(
                            0.5 * (inputLeft[i] + inputRight[i])
                        )
                    )
                )
            );
            line.read();
            // The damping low pass carries the feedback gain as its DC gain
            line.write(x + this.damping.process(echo[0]));
            const half = 0.5 * echo[1];
            outputLeft[i] =
                inputLeft[i] * dry + this.outputStageLeft.process(half) * wet;
            outputRight[i] =
                inputRight[i] * dry + this.outputStageRight.process(half) * wet;
        }
    }

    protected update() {
        const p = this.parameters;
        this.line.setTap(0, karaokeDelay(p[0]));
        this.line.setTap(1, karaokeDelay(p[0]) + WET_LAG);
        this.damping.setLowPass(
            prototypeCorner(11_025, this.sampleRate, XG_GRID_RATE),
            feedbackGain(p[1])
        );
        // The output stages keep their own delays
        this.updateCommon(p[2], p[3], STAGES_KARAOKE, p[10], false);
    }
}

/**
 * KARAOKE 1 (`14 00`): a 200 ms echo, -6 dB per repeat.
 * @internal
 */
export class XGKaraoke1 extends XGKaraokeEffect {
    protected readonly defaults = [
        63, 97, 0, 48, 0, 0, 0, 0, 0, 64, 2, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = { ...KARAOKE_RANGES, 10: [2, 2] } as const;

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
 * KARAOKE 2 (`14 01`): a 173 ms echo, -4 dB per repeat.
 * @internal
 */
export class XGKaraoke2 extends XGKaraokeEffect {
    protected readonly defaults = [
        55, 105, 0, 50, 0, 0, 0, 0, 0, 64, 1, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = { ...KARAOKE_RANGES, 10: [1, 1] } as const;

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
 * KARAOKE 3 (`14 02`): a 136 ms echo (no output stages, so both sides are the same), -3 dB per repeat, with a 100 Hz
 * high pass.
 * @internal
 */
export class XGKaraoke3 extends XGKaraokeEffect {
    protected readonly defaults = [
        43, 110, 14, 53, 0, 0, 0, 0, 0, 64, 0, 0, 0, 0, 0, 0
    ] as const;
    protected readonly ranges = { ...KARAOKE_RANGES, 10: [0, 0] } as const;

    public constructor(
        sampleRate: number,
        memory: DelayMemory,
        block: XGBlock
    ) {
        super(sampleRate, memory, block);
        this.reset();
    }
}
