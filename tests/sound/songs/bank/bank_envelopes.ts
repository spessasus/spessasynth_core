import { BankTestMaker, seconds } from "../../bank_test_maker";

const test = new BankTestMaker("Bank Envelopes", 0);

const ORGAN = { sample: "organ", sampleModes: 1 };

const play = (key: number) => test.note(key, 100, 600).wait(360);
const playMiddle = () => play(60);
const playLowAndHigh = () => {
    play(36);
    play(84);
};

test.playEach(ORGAN, playMiddle, {
    "Delay 0.5 s": { delayVolEnv: seconds(0.5) },
    "Attack 1 s": { attackVolEnv: seconds(1) },
    "Hold 0.5 s": {
        holdVolEnv: seconds(0.5),
        decayVolEnv: seconds(0.5),
        sustainVolEnv: 1000
    },
    "Decay 2 s": { decayVolEnv: seconds(2), sustainVolEnv: 1000 },
    "Sustain 12 dB lower": { decayVolEnv: seconds(0.5), sustainVolEnv: 120 },
    "Release 2 s": { releaseVolEnv: seconds(2) }
});
test.playEach({ ...ORGAN, sustainVolEnv: 1000 }, playLowAndHigh, {
    "High keys hold shorter": {
        holdVolEnv: seconds(0.3),
        keyNumToVolEnvHold: 50,
        decayVolEnv: seconds(0.1)
    },
    "High keys decay faster": {
        decayVolEnv: seconds(2),
        keyNumToVolEnvDecay: 50
    }
});

// The modulation envelope moves the pitch
const TO_PITCH = { ...ORGAN, modEnvToPitch: 2400 };
test.playEach(TO_PITCH, playMiddle, {
    "Pitch, delay 0.5 s": { delayModEnv: seconds(0.5) },
    "Pitch, attack 1 s": { attackModEnv: seconds(1) },
    "Pitch, hold 0.5 s": {
        holdModEnv: seconds(0.5),
        decayModEnv: seconds(0.5),
        sustainModEnv: 1000
    },
    "Pitch, decay 1 s": { decayModEnv: seconds(1), sustainModEnv: 1000 },
    "Pitch, sustain at half": {
        decayModEnv: seconds(0.3),
        sustainModEnv: 500
    },
    "Pitch, release 1 s": {
        releaseModEnv: seconds(1),
        releaseVolEnv: seconds(2)
    }
});
test.playEach({ ...TO_PITCH, sustainModEnv: 1000 }, playLowAndHigh, {
    "Pitch, high keys hold shorter": {
        holdModEnv: seconds(0.3),
        keyNumToModEnvHold: 50,
        decayModEnv: seconds(0.1)
    },
    "Pitch, high keys decay faster": {
        decayModEnv: seconds(0.5),
        keyNumToModEnvDecay: 50
    }
});

// The sample has a low tone, a higher one that fades out in the loop, and the highest one at the end
test.playEach(
    { sample: "parts", releaseVolEnv: seconds(8) },
    () => test.note(57, 100, 1200).wait(720),
    {
        "Plays once": { sampleModes: 0 },
        Loops: { sampleModes: 1 },
        "Starts when the key goes up": { sampleModes: 2 },
        "Loops until the key goes up": { sampleModes: 3 },
        "Loops back and forth": { sampleModes: 4 }
    }
);
test.playEach({ sample: "parts" }, () => test.note(57, 100, 1200).wait(120), {
    "Starts later": { startAddrsOffset: 13_230 },
    "Starts much later": { startAddrsCoarseOffset: 1 },
    "Ends earlier": { endAddrOffset: -13_230 },
    "Ends much earlier": { endAddrsCoarseOffset: -1 },
    "Loop starts later": { sampleModes: 1, startloopAddrsOffset: 11_025 },
    "Loop ends earlier": { sampleModes: 1, endloopAddrsOffset: -11_025 },
    "Coarse loop start": {
        sampleModes: 1,
        startloopAddrsOffset: -21_743,
        startloopAddrsCoarseOffset: 1
    },
    "Coarse loop end": {
        sampleModes: 1,
        endloopAddrsOffset: 21_743,
        endloopAddrsCoarseOffset: -1
    }
});

export const song = test.make();
