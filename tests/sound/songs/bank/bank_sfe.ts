import {
    CustomCurve,
    GeneratorTypes,
    Modulator,
    ModulatorSource
} from "../../../../src";
import { BankTestMaker, hertz, seconds } from "../../bank_test_maker";

const test = new BankTestMaker("Bank SFe", 3);

const play = () => test.note(57, 100, 840).wait(120);
const ORGAN = { sample: "organ", sampleModes: 1 };

// The LFOs change the volume, so the loudness shows their shape
const LFO_1 = { freqModLFO: hertz(1), modLfoToVolume: 150 };
const VIBRATO = { freqVibLFO: hertz(1), vibLfoToVolume: 150 };
test.playEach(ORGAN, play, {
    "LFO 1, triangle": LFO_1,
    "LFO 1, sawtooth": { ...LFO_1, modLfoWaveform: 1 },
    "LFO 1, sine": { ...LFO_1, modLfoWaveform: 2 },
    "LFO 1, square": { ...LFO_1, modLfoWaveform: 3 },
    "LFO 1, square from the middle": {
        ...LFO_1,
        modLfoWaveform: 3,
        modLfoStartPhase: 180
    },
    "LFO 1, square, fades in": {
        ...LFO_1,
        modLfoWaveform: 3,
        fadeModLFO: seconds(1)
    },
    "LFO 1 to the amplitude": {
        freqModLFO: hertz(1),
        modLfoToAmplitude: 900
    },
    "Vibrato LFO, triangle": VIBRATO,
    "Vibrato LFO, sawtooth": { ...VIBRATO, vibLfoWaveform: 1 },
    "Vibrato LFO, sine": { ...VIBRATO, vibLfoWaveform: 2 },
    "Vibrato LFO, square": { ...VIBRATO, vibLfoWaveform: 3 },
    "Vibrato LFO, square from the middle": {
        ...VIBRATO,
        vibLfoWaveform: 3,
        vibLfoStartPhase: 180
    },
    "Vibrato LFO, square, fades in": {
        ...VIBRATO,
        vibLfoWaveform: 3,
        fadeVibLFO: seconds(1)
    },
    "Vibrato LFO to the amplitude": {
        freqVibLFO: hertz(1),
        vibLfoToAmplitude: 900
    }
});

const FILTER = { initialFilterFc: hertz(1100), initialFilterQ: 120 };
test.playEach({ sample: "noise", sampleModes: 1 }, play, {
    Lowpass: FILTER,
    Highpass: { ...FILTER, filterType: 1 },
    Bandpass: { ...FILTER, filterType: 2 },
    Peak: { ...FILTER, filterType: 3 },
    Notch: { ...FILTER, filterType: 4 },
    "Resonance 15 dB higher": { ...FILTER, filterQOffset: 150 },
    "Cutoff stays below 1000 Hz": {
        initialFilterFc: hertz(200),
        modEnvToFilterFc: 6000,
        maxFilterFc: hertz(1000)
    },
    "Vibrato LFO to the filter": {
        initialFilterFc: hertz(500),
        freqVibLFO: hertz(1),
        vibLfoToFilterFc: 3600
    }
});

// The second modulation envelope
const TO_PITCH = { modEnv2ToPitch: 2400 };
const DECAY = { decayModEnv2: seconds(0.2), sustainModEnv2: 1000 };
test.playEach({ sample: "saw", sampleModes: 1 }, play, {
    "Envelope 2, delay": { ...TO_PITCH, delayModEnv2: seconds(0.4) },
    "Envelope 2, attack": { ...TO_PITCH, attackModEnv2: seconds(0.8) },
    "Envelope 2, hold": { ...TO_PITCH, ...DECAY, holdModEnv2: seconds(0.4) },
    "Envelope 2, decay": { ...TO_PITCH, ...DECAY, decayModEnv2: seconds(1) },
    "Envelope 2, sustain": { ...TO_PITCH, ...DECAY, sustainModEnv2: 500 },
    "Envelope 2, release": {
        ...TO_PITCH,
        releaseModEnv2: seconds(0.1),
        releaseVolEnv: seconds(4)
    },
    "Envelope 2 to the filter": {
        modEnv2ToFilterFc: -4800,
        attackModEnv2: seconds(0.8)
    },
    // The key 57 is a bit below the center, 60
    "Envelope 2, low keys hold longer": {
        ...TO_PITCH,
        ...DECAY,
        holdModEnv2: seconds(0.1),
        keyNumToModEnv2Hold: 1000
    },
    "Envelope 2, low keys decay slower": {
        ...TO_PITCH,
        ...DECAY,
        keyNumToModEnv2Decay: 1000
    }
});

test.playEach(ORGAN, play, {
    "Second decay": {
        decayVolEnv: seconds(0.5),
        sustainVolEnv: 60,
        decay2VolEnv: seconds(4),
        sustain2VolEnv: 900
    },
    "12 dB louder": { gain: 120 },
    "Starts half a second late": { delayVoice: seconds(0.5) }
});
test.sound("Doesn't stop with the key", {
    ...ORGAN,
    ignoreNoteOff: 1,
    decayVolEnv: seconds(1.5),
    sustainVolEnv: 1000
});
test.note(57, 100, 240).wait(1200);

// The curve goes up fast, then falls slowly
const CC = 16;
const curve = new CustomCurve([
    { x: 0, y: 0 },
    { x: 4096, y: 16_384 },
    { x: 16_384, y: 4096 }
]);
test.sound("CC 16 with its own curve", {
    ...ORGAN,
    modulators: [
        new Modulator(
            new ModulatorSource(CC, curve, true),
            new ModulatorSource(),
            GeneratorTypes.coarseTune,
            24
        )
    ]
}).noteOn(48, 100);
for (const value of [0, 32, 64, 127]) test.cc(CC, value).wait(240);
test.noteOff(48);

export const song = test.make();
