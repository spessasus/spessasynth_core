// The cutoff sum: initialFilterFc, its modulators and the envelope and LFO excursions are summed with no clamp
// In between, only the final cutoff is limited (SFe 4.0, section 8.1.2)
import {
    type BasicSample,
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../../src";
import { check, finish } from "../../utils/check";
import { levelDb, loudest } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";
import { sfeRoundTrip } from "./sfe_test_utils";

const play = (gens: Partial<Record<GeneratorType, number>>, plus = 0) =>
    renderLeft(
        makeBank(noiseSample(), gens, (zone) => {
            if (plus !== 0)
                zone.addModulators(
                    // No controller as both sources is a constant 1
                    new Modulator(
                        new ModulatorSource(),
                        new ModulatorSource(),
                        GeneratorTypes.initialFilterFc,
                        plus
                    )
                );
        }),
        note(0, 2, 60),
        1
    );
const level = (b: Float32Array) => levelDb(b, 0.2, 1);

// A held mod env takes 6000 away from 13500 plus a constant 5000
const held = {
    [GeneratorTypes.initialFilterFc]: 13_500,
    [GeneratorTypes.modEnvToFilterFc]: -6000,
    [GeneratorTypes.holdModEnv]: 2000
};
const summed = await play(held, 5000);
const at12500 = await play({ [GeneratorTypes.initialFilterFc]: 12_500 });
const at7500 = await play({ [GeneratorTypes.initialFilterFc]: 7500 });
check(
    Math.abs(level(summed) - level(at12500)) < 0.3,
    `18500 minus 6000 sounds like a cutoff of 12500 (${(level(summed) - level(at12500)).toFixed(2)} dB off)`
);
check(
    level(summed) - level(at7500) > 6,
    "the sum is not clamped to 13500 before the envelope (that would give 7500)"
);

// No floor either: a stored 500 is not raised to 1500 before the envelope adds 6000
const low = await renderLeft(
    sfeRoundTrip(
        makeBank(
            noiseSample(),
            {
                [GeneratorTypes.modEnvToFilterFc]: 6000,
                [GeneratorTypes.holdModEnv]: 2000
            },
            // Unvalidated, the setter would clamp it to 1500
            (zone) =>
                zone.setGenerator(GeneratorTypes.initialFilterFc, 500, false)
        )
    ),
    note(0, 2, 60),
    1
);
const at6500 = await play({ [GeneratorTypes.initialFilterFc]: 6500 });
check(
    Math.abs(level(low) - level(at6500)) < 0.3,
    `500 plus 6000 sounds like a cutoff of 6500 (${(level(low) - level(at6500)).toFixed(2)} dB off)`
);

// A downward modulator still counts when the rest of the sum is above 13500
// Testcase: SC-8820 MG Square converted from Sound Canvas VA, 13299 + 1912 (velocity) - 800 (CC 71)
const downward = await play({ [GeneratorTypes.initialFilterFc]: 13_299 }, 1112);
const open = await play({});
check(
    level(downward) - level(open) > -0.5,
    "13299 + 1112 is still open without an envelope"
);
const downwardEnv = await play(
    {
        [GeneratorTypes.initialFilterFc]: 13_299,
        [GeneratorTypes.modEnvToFilterFc]: -2302,
        [GeneratorTypes.holdModEnv]: 2000
    },
    1112
);
const at12109 = await play({ [GeneratorTypes.initialFilterFc]: 12_109 });
check(
    Math.abs(level(downwardEnv) - level(at12109)) < 0.3,
    `13299 + 1112 - 2302 sounds like a cutoff of 12109 (${(level(downwardEnv) - level(at12109)).toFixed(2)} dB off)`
);

// Moves the cutoff sum to another value after half a second of a note, with CC 1
const move = async (
    sample: BasicSample,
    from: number,
    to: number,
    gens: Partial<Record<GeneratorType, number>> = {}
) =>
    renderLeft(
        makeBank(
            sample,
            { [GeneratorTypes.initialFilterFc]: from, ...gens },
            (zone) => {
                zone.addModulators(
                    new Modulator(
                        new ModulatorSource(
                            MIDIControllers.modulationWheel,
                            ModulatorCurveTypes.linear,
                            true
                        ),
                        new ModulatorSource(),
                        GeneratorTypes.initialFilterFc,
                        to - from
                    )
                );
            }
        ),
        [
            ...note(0, 3, 60),
            { time: 0.5, run: (s) => s.controllerChange(0, 1, 127) }
        ],
        3
    );

// The sum can be far outside of the audible range. Moving the cutoff back into it starts at once,
// And so does moving it under a ceiling
const soon = async (
    from: number,
    to: number,
    gens?: Partial<Record<GeneratorType, number>>
) => levelDb(await move(noiseSample(), from, to, gens), 0.51, 0.54);
const ceiling = { [GeneratorTypes.maxFilterFc]: 6000 };
const starts: [string, number][] = [
    [
        "closing the filter from above 13500",
        (await soon(18_000, 9000)) - (await soon(13_500, 9000))
    ],
    [
        "opening the filter from below 1500",
        (await soon(-1000, 8000)) - (await soon(1500, 8000))
    ],
    [
        "closing the filter from above a ceiling",
        (await soon(13_500, 2000, ceiling)) - (await soon(6000, 2000, ceiling))
    ]
];
for (const [name, difference] of starts) {
    check(
        Math.abs(difference) < 1,
        `${name} starts at once (${difference.toFixed(2)} dB off)`
    );
}

// Moving the cutoff far below the audible range must not thump.
// The old output of the filter would turn into a growing offset
for (const [type, name] of [
    "lowpass",
    "highpass",
    "bandpass",
    "peak",
    "notch"
].entries()) {
    for (const from of [12_000, 7000]) {
        const left = await move(sineSample(), from, -9000, {
            [GeneratorTypes.filterType]: type
        });
        const peak = loudest(left, 0.7, left.length / SAMPLE_RATE);
        // The sine itself peaks at 0.13
        check(
            peak < 0.2,
            `a ${name} moved from ${from} does not thump (peak ${peak.toFixed(3)})`
        );
    }
}

// An envelope that starts in the middle of the note still sees the sum of 18500
const late = {
    [GeneratorTypes.modEnvToFilterFc]: -6000,
    [GeneratorTypes.delayModEnv]: -1200,
    [GeneratorTypes.holdModEnv]: 2000
};
const lateEnvelope = levelDb(await play(late, 5000), 0.8, 1);
const steady = levelDb(
    await play({ [GeneratorTypes.initialFilterFc]: 12_500 }),
    0.8,
    1
);
check(
    Math.abs(lateEnvelope - steady) < 0.5,
    `an envelope in the middle of a note uses the whole sum (${(lateEnvelope - steady).toFixed(2)} dB off)`
);

finish("filter_cutoff_sum_test");
