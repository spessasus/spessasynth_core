import {
    GeneratorTypes,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource,
    ModulatorTransformTypes
} from "../../../../src";
import { BankTestMaker, seconds, type SoundZone } from "../../bank_test_maker";

const test = new BankTestMaker("Bank Splits", 2);

const ORGAN: SoundZone = { sample: "organ", sampleModes: 1 };
const SAW: SoundZone = { sample: "saw", sampleModes: 1 };

const playKeys = (...keys: number[]) => {
    for (const key of keys) test.note(key, 100, 240);
    test.wait(240);
};
const playVelocities = (...velocities: number[]) => {
    for (const velocity of velocities) test.note(60, velocity, 240);
    test.wait(240);
};

// Which zones play
test.sound(
    "Low and high keys",
    { ...ORGAN, keys: { min: 0, max: 59 } },
    { ...SAW, keys: { min: 60, max: 127 } }
);
playKeys(47, 59, 60, 72);
test.sound(
    "Soft and hard",
    { ...ORGAN, velocities: { min: 0, max: 63 } },
    { ...SAW, velocities: { min: 64, max: 127 } }
);
playVelocities(30, 63, 64, 127);
test.sound(
    "The keys in the middle play both",
    { ...ORGAN, keys: { min: 0, max: 64 } },
    { ...SAW, keys: { min: 57, max: 127 } }
);
playKeys(56, 57, 64, 65);
test.sound("No zone for the high keys", {
    ...ORGAN,
    keys: { min: 0, max: 59 }
});
playKeys(59, 60);

// Where they play
test.sound(
    "Stereo",
    { sample: "slow L", sampleModes: 1, pan: -500 },
    { sample: "slow R", sampleModes: 1, pan: 500 }
);
playKeys(48, 60);
test.sound("Half left", { ...SAW, pan: -250 });
playKeys(48, 60);

// Which notes end each other
const NEVER_ENDS = { releaseVolEnv: seconds(8) };
test.sound("Without a class", { ...ORGAN, ...NEVER_ENDS });
playKeys(48, 64, 79);
test.sound("One class", { ...ORGAN, ...NEVER_ENDS, exclusiveClass: 1 });
playKeys(48, 64, 79);
test.sound(
    "Two classes",
    {
        ...ORGAN,
        ...NEVER_ENDS,
        exclusiveClass: 1,
        keys: { min: 0, max: 59 }
    },
    {
        ...ORGAN,
        ...NEVER_ENDS,
        exclusiveClass: 2,
        keys: { min: 60, max: 127 }
    }
);
playKeys(48, 72, 55, 79);

// Level and pitch
for (const [name, generators] of [
    ["10 dB quieter", { initialAttenuation: 250 }],
    ["Velocity is always 40", { velocity: 40 }],
    ["Key is always 48", { keyNum: 48 }],
    ["7 semitones up", { coarseTune: 7 }],
    ["Another root key", { overridingRootKey: 69 }],
    ["Half steps between the keys", { scaleTuning: 50 }]
] as const) {
    test.sound(name, { ...ORGAN, ...generators });
    playKeys(48, 60, 72);
}
test.sound("Two zones, 5 cents apart", SAW, { ...SAW, fineTune: 5 });
playKeys(48, 48, 60, 72);

// Modulators
const CC = 16;
const cc = (curve: keyof typeof ModulatorCurveTypes, isBipolar = false) =>
    new ModulatorSource(CC, ModulatorCurveTypes[curve], true, isBipolar);
const NONE = new ModulatorSource();
test.sound("Soft notes are dark", {
    ...SAW,
    modulators: [
        new Modulator(
            new ModulatorSource(
                ModulatorControllerSources.noteOnVelocity,
                ModulatorCurveTypes.linear,
                false,
                false,
                true
            ),
            NONE,
            GeneratorTypes.initialFilterFc,
            -9600
        )
    ]
});
playVelocities(30, 60, 90, 120);
test.sound("Low keys left, high keys right", {
    ...SAW,
    modulators: [
        new Modulator(
            new ModulatorSource(
                ModulatorControllerSources.noteOnKeyNum,
                ModulatorCurveTypes.linear,
                false,
                true
            ),
            NONE,
            GeneratorTypes.pan,
            1000
        )
    ]
});
playKeys(36, 60, 84);
for (const [name, modulator] of [
    [
        "CC 16, linear",
        new Modulator(cc("linear"), NONE, GeneratorTypes.coarseTune, 24)
    ],
    [
        "CC 16, concave",
        new Modulator(cc("concave"), NONE, GeneratorTypes.coarseTune, 24)
    ],
    [
        "CC 16, convex",
        new Modulator(cc("convex"), NONE, GeneratorTypes.coarseTune, 24)
    ],
    [
        "CC 16, switch",
        new Modulator(cc("switch"), NONE, GeneratorTypes.coarseTune, 24)
    ],
    [
        "CC 16, up and down",
        new Modulator(cc("linear", true), NONE, GeneratorTypes.coarseTune, 24)
    ],
    [
        "CC 16, absolute value",
        new Modulator(
            cc("linear", true),
            NONE,
            GeneratorTypes.coarseTune,
            24,
            ModulatorTransformTypes.absolute
        )
    ],
    [
        "CC 16 times the pressure",
        new Modulator(
            cc("linear"),
            new ModulatorSource(ModulatorControllerSources.channelPressure),
            GeneratorTypes.coarseTune,
            24
        )
    ]
] as const) {
    test.sound(name, { ...ORGAN, modulators: [modulator] })
        .pressure(64)
        .noteOn(48, 100);
    for (const value of [0, 40, 80, 120]) test.cc(CC, value).wait(240);
    test.noteOff(48).cc(CC, 0).wait(120);
}

export const song = test.make();
