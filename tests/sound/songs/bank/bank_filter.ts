import { BankTestMaker, hertz, seconds } from "../../bank_test_maker";

const test = new BankTestMaker("Bank Filter", 1);

export const everyInterpolation = true;

// Far from the pitch of the sample, where the interpolation types sound different
for (const sample of ["saw", "noise"]) {
    test.sound(`No filter, ${sample}`, { sample, sampleModes: 1 });
    for (const key of [24, 36, 72, 96]) test.note(key, 100, 360).wait(120);
}

const SAW = {
    sample: "saw",
    sampleModes: 1,
    initialFilterFc: hertz(500)
};
test.playEach(SAW, () => test.note(45, 100, 840).wait(120), {
    "Cutoff 500 Hz": {},
    "Cutoff 2000 Hz": { initialFilterFc: hertz(2000) },
    "Resonance 20 dB": { initialFilterQ: 200 },
    "Envelope up": {
        modEnvToFilterFc: 3600,
        attackModEnv: seconds(0.2),
        holdModEnv: seconds(0.2),
        decayModEnv: seconds(0.4),
        sustainModEnv: 1000
    },
    "Envelope down": {
        initialFilterFc: hertz(4000),
        modEnvToFilterFc: -3600,
        attackModEnv: seconds(0.5)
    },
    "LFO 1 to the filter": { modLfoToFilterFc: 2400, freqModLFO: hertz(1.2) },
    "LFO 1 to the filter, later and faster": {
        modLfoToFilterFc: 2400,
        freqModLFO: hertz(2),
        delayModLFO: seconds(0.4)
    },
    "LFO 1 to the pitch": { modLfoToPitch: 700, freqModLFO: hertz(1.2) },
    "LFO 1 to the volume": { modLfoToVolume: 120, freqModLFO: hertz(1.2) },
    Vibrato: { vibLfoToPitch: 700, freqVibLFO: hertz(1.2) },
    "Vibrato, later and faster": {
        vibLfoToPitch: 700,
        freqVibLFO: hertz(2),
        delayVibLFO: seconds(0.4)
    },
    Everything: {
        initialFilterQ: 150,
        modEnvToFilterFc: 2400,
        decayModEnv: seconds(1),
        sustainModEnv: 1000,
        modLfoToFilterFc: 600,
        modLfoToVolume: 60,
        freqModLFO: hertz(3),
        vibLfoToPitch: 100,
        freqVibLFO: hertz(5)
    }
});

export const song = test.make();
