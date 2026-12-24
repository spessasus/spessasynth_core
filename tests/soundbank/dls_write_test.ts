// Writing a bank as DLS keeps how its presets play: preset offsets, preset modulators that match a default one,
// Loop points outside the sample or in reverse order, and the log groups when writing fails
import { expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    Modulator,
    SoundBankLoader,
    SPESSASYNTH_DEFAULT_MODULATORS,
    SpessaLog
} from "../../src";
import { DownloadableSoundsRegion } from "../../src/soundbank/downloadable_sounds/region";
import { makeBank, sineSample } from "../synth/sfe/sfe_test_utils";

SpessaLog.setLogLevel(false, false, false);

const viaDLS = (bank: BasicSoundBank) =>
    SoundBankLoader.fromArrayBuffer(bank.writeDLS());

// The generators and modulators of the one voice that plays the key
const voiceOf = (bank: BasicSoundBank, velocity = 127) =>
    bank.presets[0].getVoiceParameters(69, velocity)[0];

test("a preset zone holds offsets, which may lie outside the limits of the values they are added to", () => {
    const bank = makeBank(sineSample());
    // The value is kept as it is, the way the SF2 reader keeps it
    bank.presets[0].zones[0].setGenerator(
        GeneratorTypes.initialFilterFc,
        -2400,
        false
    );
    const original = voiceOf(bank).generators[GeneratorTypes.initialFilterFc];
    const written = voiceOf(viaDLS(bank)).generators[
        GeneratorTypes.initialFilterFc
    ];
    // A preset filter offset of -2400 is kept
    expect(original).toBe(11_100);
    expect(written).toBeNear(original, 1);

    // The limits apply to the sum, not to the instrument value before it.
    // Testcase: A320U.sf2, preset 0:127:109
    bank.presets[0].zones[0].setGenerator(
        GeneratorTypes.initialFilterFc,
        -900,
        false
    );
    bank.instruments[0].zones[0].setGenerator(
        GeneratorTypes.initialFilterFc,
        14_400,
        false
    );
    const summed = voiceOf(viaDLS(bank)).generators[
        GeneratorTypes.initialFilterFc
    ];
    expect(
        summed,
        "an instrument value above the limit is summed before it's limited"
    ).toBe(13_500);
});

// Testcase: The Ultimate Earthbound Soundfont.sf2, preset 0:0:5
test("a preset modulator adds to the default modulator that it matches, so it adds to it in DLS too", () => {
    const velocityToAttenuation = SPESSASYNTH_DEFAULT_MODULATORS.find(
        (m) =>
            m.destination === GeneratorTypes.initialAttenuation &&
            m.primarySource.toString().startsWith("noteOnVelocity")
    )!;
    const withPresetAmount = (amount: number) => {
        const bank = makeBank(sineSample());
        const presetModulator = Modulator.copyFrom(velocityToAttenuation);
        presetModulator.transformAmount = amount;
        bank.presets[0].globalZone.addModulators(presetModulator);
        return bank;
    };
    const amountOf = (modulators: readonly Modulator[]) =>
        modulators.find((m) => Modulator.isIdentical(m, velocityToAttenuation))
            ?.transformAmount;

    // The Earthbound preset adds 800
    const flattened = withPresetAmount(800).presets[0].toFlattenedInstrument();
    expect(
        amountOf(flattened.zones[0].modulators),
        "a preset modulator adds to the default one it matches"
    ).toBe(1760);

    // The DLS reader limits attenuation modulators to 960, so a smaller sum is read back
    const bank = withPresetAmount(-480);
    const original = amountOf(voiceOf(bank, 64).modulators);
    const written = amountOf(voiceOf(viaDLS(bank), 64).modulators) ?? 0;
    expect(original).toBe(480);
    expect(written).toBeNear(480, 1);
});

// The loop of the voice, in sample points
const loopOf = (bank: BasicSoundBank) => {
    const { sample, generators: g } = voiceOf(bank);
    return {
        start:
            sample.loopStart +
            g[GeneratorTypes.startloopAddrsOffset] +
            g[GeneratorTypes.startloopAddrsCoarseOffset] * 32_768,
        end:
            sample.loopEnd +
            g[GeneratorTypes.endloopAddrsOffset] +
            g[GeneratorTypes.endloopAddrsCoarseOffset] * 32_768
    };
};

// The loop that plays: the synthesizer limits the points to 0 and swaps them
const playing = (loop: { start: number; end: number }) => {
    const a = Math.max(0, loop.start);
    const b = Math.max(0, loop.end);
    return { start: Math.min(a, b), end: Math.max(a, b) };
};

// DLS stores loop points as unsigned numbers, so a point before the start is written as 0,
// And a loop is written with its points in order, which is how it plays
test("the loop of a sample or a zone is written the way it plays", () => {
    const sample = sineSample();
    sample.loopStart = 1000;
    sample.loopEnd = 100;
    const reversed = viaDLS(makeBank(sample)).samples[0];
    expect(
        reversed,
        "a sample loop in reverse order is written in order"
    ).toMatchObject({ loopStart: 100, loopEnd: 1000 });

    const cases: [string, number, number, number, number][] = [
        // The name, the offsets of the loop start and end, and the loop that plays
        ["a zone loop that starts before the sample", -1100, 0, 0, 1000],
        ["a zone loop in reverse order", 2000, 0, 1000, 2100]
    ];
    for (const [name, startOffset, endOffset, start, end] of cases) {
        const s = sineSample();
        s.loopStart = 100;
        s.loopEnd = 1000;
        const bank = makeBank(s, {
            [GeneratorTypes.startloopAddrsOffset]: startOffset,
            [GeneratorTypes.endloopAddrsOffset]: endOffset
        });
        const original = playing(loopOf(bank));
        const written = loopOf(viaDLS(bank));
        const text = `${name} plays the same loop`;
        expect(original, text).toMatchObject({ start, end });
        expect(written, text).toMatchObject({ start, end });
    }
});

// A loop of length 0 doesn't play, so DLS gets no loop instead of one that some players might loop on
test("a zone loop with both points before the sample is written as no loop", () => {
    const s = sineSample();
    s.loopStart = 100;
    s.loopEnd = 1000;
    const bank = makeBank(s, {
        [GeneratorTypes.startloopAddrsOffset]: -1100,
        [GeneratorTypes.endloopAddrsOffset]: -1200
    });
    const original = playing(loopOf(bank));
    const mode = voiceOf(viaDLS(bank)).generators[GeneratorTypes.sampleModes];
    expect(original).toMatchObject({ start: 0, end: 0 });
    expect(mode).toBe(0);
});

test("a failed write closes the log group of the instrument it was writing", () => {
    let open = 0;
    const functions = { ...SpessaLog.logFunctions };
    SpessaLog.logFunctions.group = () => open++;
    SpessaLog.logFunctions.groupCollapsed = () => open++;
    SpessaLog.logFunctions.groupEnd = () => open--;
    SpessaLog.groupEnabled = true;
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const write = DownloadableSoundsRegion.prototype.write;
    DownloadableSoundsRegion.prototype.write = () => {
        throw new Error("Test error");
    };
    try {
        expect(() => makeBank(sineSample()).writeDLS()).toThrow("Test error");
    } finally {
        DownloadableSoundsRegion.prototype.write = write;
        SpessaLog.groupEnabled = false;
        Object.assign(SpessaLog.logFunctions, functions);
    }
    expect(open).toBe(0);
});
