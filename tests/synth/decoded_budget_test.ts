import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { check, finish } from "../utils/check";
import { encodeVorbis } from "../utils/encode_vorbis";

// Checks SynthProcessorOptions.decodedSampleBudget: the decoded data stays under the budget
// And the output is the same as without a budget (released samples decode to the same data)

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

const rate = 44_100;
const programs = 12;
// Two of the samples fit, a third one is over it
const budget = 512 * 1024;

// Each program plays its own compressed sample of one second
const testBank = new BasicSoundBank();
for (let program = 0; program < programs; program++) {
    const wave = Float32Array.from(
        { length: rate },
        (_, i) => 0.5 * Math.sin((2 * Math.PI * 110 * (program + 1) * i) / rate)
    );
    const sample = new EmptySample();
    sample.name = `Sine ${program}`;
    sample.setRawData(await encodeVorbis([wave], rate), rate);
    const instrument = new BasicInstrument();
    instrument.createZone(sample);
    const preset = new BasicPreset(testBank);
    preset.program = program;
    preset.createZone(instrument);
    testBank.addSamples([sample]);
    testBank.addInstruments([instrument]);
    testBank.addPresets([preset]);
}
testBank.flush();
const file = testBank.writeSF3();

const renderSong = (decodedSampleBudget: number) => {
    // A fresh bank each time, so no decoded data carries over
    const bank = SoundBankLoader.fromArrayBuffer(file);
    const proc = new SpessaSynthProcessor(rate, { decodedSampleBudget });
    proc.soundBankManager.addSoundBank(bank, "main");
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const out = new Array<number>();
    let peak = 0;
    // Walk the programs twice so released samples play again
    for (let pass = 0; pass < 2; pass++) {
        for (let program = 0; program < programs; program++) {
            proc.programChange(0, program);
            proc.programChange(1, (program + 5) % programs);
            proc.noteOn(0, 60, 100);
            proc.noteOn(1, 60, 100);
            for (let q = 0; q < 40; q++) {
                left.fill(0);
                right.fill(0);
                proc.process(left, right, 0, 128);
                out.push(...left, ...right);
            }
            proc.noteOff(0, 60);
            proc.noteOff(1, 60);
            peak = Math.max(peak, proc.decodedSampleBytes);
        }
    }
    const decodedNow = bank.samples.reduce(
        (sum, s) => sum + (s.releaseDecoded() ? 1 : 0),
        0
    );
    return { out, peak, decodedNow };
};

const free = renderSong(Infinity);
const limited = renderSong(budget);

check(free.peak === 0, "no budget means no tracking");
check(
    limited.peak > 0 && limited.peak <= budget,
    `tracked decoded data peaks at ${(limited.peak / 1024).toFixed(0)} kB (budget ${budget / 1024} kB)`
);
check(
    limited.decodedNow === 2 && free.decodedNow === programs,
    `fewer samples stay decoded: ${limited.decodedNow} with the budget, ${free.decodedNow} without`
);
check(
    free.out.some((point) => Math.abs(point) > 0.02),
    "the programs can be heard"
);
let same = free.out.length === limited.out.length;
for (let i = 0; same && i < free.out.length; i++) {
    same = free.out[i] === limited.out[i];
}
check(same, "the output is the same with and without the budget");

finish("decoded_budget_test");
