// An open filter that closes in the middle of a note, and filters that get very loud
import { GeneratorTypes } from "../../../src";
import { check, finish } from "../../utils/check";
import { loudest } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";

// The biggest jump between two samples, which is what a click looks like
const biggestStep = (buffer: Float32Array, from: number, to: number) => {
    let step = 0;
    for (let i = Math.ceil(from * SAMPLE_RATE); i < to * SAMPLE_RATE; i++)
        step = Math.max(step, Math.abs(buffer[i] - buffer[i - 1]));
    return step;
};

// An open filter that an envelope closes at once must not click, it continues from the sound it let through
let openStep = 0;
for (const delay of [-1200, -1190, -1180, -1170, -1160, -1150]) {
    const left = await renderLeft(
        makeBank(sineSample(), {
            [GeneratorTypes.initialFilterFc]: 13_500,
            [GeneratorTypes.modEnvToFilterFc]: -4000,
            [GeneratorTypes.delayModEnv]: delay,
            [GeneratorTypes.holdModEnv]: 2000
        }),
        note(0, 2, 60),
        1
    );
    openStep = Math.max(openStep, biggestStep(left, 0.4, 0.7));
}
// The sine itself moves by less than 0.005 per sample
check(
    openStep < 0.01,
    `closing an open filter at once does not click (biggest step ${openStep.toFixed(4)})`
);

// And it must not thump either. Noise makes the output jump between samples, which a low cutoff can amplify
for (const amount of [-6000, -8000, -10_000]) {
    const left = await renderLeft(
        makeBank(noiseSample(), {
            [GeneratorTypes.initialFilterFc]: 13_500,
            [GeneratorTypes.modEnvToFilterFc]: amount,
            [GeneratorTypes.delayModEnv]: -1200,
            [GeneratorTypes.holdModEnv]: 2000
        }),
        note(0, 2, 60),
        1
    );
    const before = loudest(left, 0.1, 0.45);
    const after = loudest(left, 0.45, 0.9);
    check(
        after <= before * 1.05,
        `closing an open filter by ${-amount} cents does not thump (${before.toFixed(3)} before, ${after.toFixed(3)} after)`
    );
}

// A fast LFO on a filter with high resonance can make it grow without limit. That must not turn into NaN,
// Which would stay in the effects and break everything after the note
const extreme = await renderLeft(
    makeBank(noiseSample(), {
        [GeneratorTypes.initialFilterFc]: 8000,
        [GeneratorTypes.initialFilterQ]: 400,
        [GeneratorTypes.freqModLFO]: 3971,
        [GeneratorTypes.delayModLFO]: -12_000,
        [GeneratorTypes.modLfoToFilterFc]: 12_000
    }),
    note(0, 2, 60),
    2
);
check(
    extreme.every((v) => Number.isFinite(v)),
    "an extreme filter LFO does not turn the sound into NaN"
);

// A high resonance makes the filter itself very loud, with the attenuation lowering it only afterwards.
// Starting over there would click again and again
const loud = await renderLeft(
    makeBank(sineSample(), {
        [GeneratorTypes.initialFilterFc]: 6900,
        [GeneratorTypes.filterQOffset]: 800,
        [GeneratorTypes.initialAttenuation]: 600
    }),
    note(0, 2),
    2
);
const loudStep = biggestStep(loud, 1, 2);
const loudPeak = loudest(loud, 1, 2);
check(
    loudPeak > 0.01 && loudStep < loudPeak * 0.1,
    `a steady note with high resonance does not click (biggest step ${loudStep.toFixed(3)} at a peak of ${loudPeak.toFixed(3)})`
);

// Float samples can be far above 1, and the attenuation lowers them only afterwards
const loudSample = sineSample();
loudSample.setAudioData(
    loudSample.getAudioData().map((v) => v * 32_768),
    SAMPLE_RATE
);
const scaled = await renderLeft(
    makeBank(loudSample, {
        [GeneratorTypes.initialFilterFc]: 8000,
        [GeneratorTypes.initialAttenuation]: 903
    }),
    note(0, 2),
    2
);
const scaledStep = biggestStep(scaled, 1, 2);
const scaledPeak = loudest(scaled, 1, 2);
check(
    scaledPeak > 0.01 && scaledStep < scaledPeak * 0.1,
    `a loud float sample with attenuation does not click (biggest step ${scaledStep.toFixed(3)} at a peak of ${scaledPeak.toFixed(3)})`
);

finish("filter_click_test");
