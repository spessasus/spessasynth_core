import { expect, test } from "vitest";
import {
    AudioFiles,
    BasicSample,
    BasicSoundBank,
    EmptySample,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import { makeTestBank } from "../sound/test_bank";
import { joinBytes } from "./sfe_file_builder";

// Checks loading without sample data, loading with views, sample lengths and stored data

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

const ascii = (text: string) =>
    new Uint8Array([...text].map((c) => c.charCodeAt(0)));

/**
 * Everything about a sample except its data.
 */
const headerOf = (s: BasicSample) => ({
    name: s.name,
    sampleRate: s.sampleRate,
    originalKey: s.originalKey,
    pitchCorrection: s.pitchCorrection,
    loopStart: s.loopStart,
    loopEnd: s.loopEnd,
    sampleType: s.sampleType,
    linkedSample: s.linkedSample?.name,
    sampleLength: s.sampleLength
});

const write = (b: BasicSoundBank) =>
    new Uint8Array(b.writeSF2({ writeExtendedLimits: true }));

const testBank = await makeTestBank();

for (const [format, file] of [
    ["SF2", testBank.writeSF2()],
    ["SF3", testBank.writeSF3()],
    ["SFe", testBank.writeSFe()],
    ["DLS", testBank.writeDLS()]
] as const) {
    test(`${format}: a bank loaded with views or without sample data is the same bank`, () => {
        const full = SoundBankLoader.fromArrayBuffer(file);
        const views = SoundBankLoader.fromArrayBuffer(file, {
            copySampleData: false
        });
        const empty = SoundBankLoader.fromArrayBuffer(file, {
            sampleData: false
        });

        // The same structure and order, and the same lengths before anything is decoded
        for (const bank of [views, empty]) {
            expect(bank.presets.map((p) => p.name)).toEqual(
                full.presets.map((p) => p.name)
            );
            expect(bank.instruments.map((i) => i.name)).toEqual(
                full.instruments.map((i) => i.name)
            );
            expect(bank.samples.map((s) => headerOf(s))).toEqual(
                full.samples.map((s) => headerOf(s))
            );
        }

        for (const [i, sample] of full.samples.entries()) {
            const { name, sampleLength } = sample;
            const audio = sample.getAudioData();
            expect(audio, name).toHaveLength(sampleLength);
            expect(views.samples[i].getAudioData(), name).toEqual(audio);

            // Decoding cuts or fills to the length, so the length read from an SF3 stream is checked against
            // The stream itself. SFe stores its own lengths, which may differ from the stream on purpose.
            // A stream may decode to more points than its last page counts, those are dropped
            const rawData = sample.getRawData();
            if (format === "SF3") {
                const [stream] = AudioFiles.decode(rawData as Uint8Array);
                expect(stream.length, name).toBeGreaterThanOrEqual(
                    sampleLength
                );
            }

            const withoutData = empty.samples[i];
            expect(sample.hasData, name).toBe(true);
            expect(withoutData.hasData, name).toBe(false);
            expect(withoutData.getRawData(), name).toBeUndefined();
            expect(() => withoutData.getAudioData(), name).toThrow();

            // The data moves without changes
            if (rawData instanceof Int16Array) withoutData.setRawData(rawData);
            else if (rawData) withoutData.setRawData(rawData, sampleLength);
            else withoutData.setAudioData(audio, sample.sampleRate);
        }

        // Writing the copied, viewed and restored banks gives the same file
        const written = write(full);
        expect(write(views)).toEqual(written);
        expect(write(empty)).toEqual(written);
    });
}

test("a sample without its data keeps its length", () => {
    const { samples } = SoundBankLoader.fromArrayBuffer(testBank.writeSF2());
    const { sampleLength } = samples[0];
    samples[0].releaseData();
    expect(samples[0]).toMatchObject({ hasData: false, sampleLength });
});

test("the audio of a file always has the given length", () => {
    const s = new EmptySample();
    const wav = new Uint8Array(
        AudioFiles.writeWAV([new Float32Array([0.5, 0.25, -1])], 44_100, {
            format: "s16le",
            normalizeAudio: false
        })
    );
    s.setRawData(wav, 2);
    // Longer data is cut
    expect([...s.getAudioData()]).toEqual([0.5, 0.25]);
    expect(s.sampleLength).toBe(2);
    s.setRawData(wav, 3 + 8192);
    const filled = s.getAudioData();
    // Missing points are zeros
    expect(filled).toHaveLength(3 + 8192);
    expect(filled[2]).toBe(-1);
    expect(filled.subarray(3).every((v) => v === 0)).toBe(true);
    // There's no limit on how many points can be missing
    s.setRawData(wav, 3 + 100_000);
    const long = s.getAudioData();
    expect(long).toHaveLength(3 + 100_000);
    expect(long[2]).toBe(-1);
    expect(long.subarray(3).every((v) => v === 0)).toBe(true);
    // 16-bit points are as long as the sample, even with a length passed from JavaScript
    const untyped = s as unknown as {
        setRawData(points: Int16Array, sampleLength: number): void;
    };
    untyped.setRawData(new Int16Array([16_384, 8192, -32_768]), 3 + 8193);
    expect(s.sampleLength).toBe(3);
    expect([...s.getAudioData()]).toEqual([0.5, 0.25, -1]);
    s.setAudioData(new Float32Array(7), 22_050);
    // New audio replaces the data and its length
    expect(s).toMatchObject({ sampleLength: 7, sampleRate: 22_050 });
    expect(s.getRawData()).toBeUndefined();
});

test("a failed decode is remembered until the sample gets new data", () => {
    const warnings = new Array<string>();
    const warn = SpessaLog.warn.bind(SpessaLog);
    SpessaLog.warn = (...args: unknown[]) => {
        warnings.push(args.join(" "));
    };
    const s = new EmptySample();
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3, 4]);
    s.setRawData(flac, 4);
    // Data that can't be decoded is decoded only once
    expect(() => s.getAudioData()).toThrow();
    expect(() => s.getAudioData()).toThrow();
    expect(warnings).toHaveLength(1);
    s.setRawData(new Int16Array([16_384, 8192]));
    expect(
        [...s.getAudioData()],
        "new data is decoded after a failure"
    ).toEqual([0.5, 0.25]);
    s.setRawData(flac, 4);
    // New data that can't be decoded fails again
    expect(() => s.getAudioData()).toThrow();
    expect(warnings).toHaveLength(2);
    SpessaLog.warn = warn;
});

test("resampling needs a rate to convert to", () => {
    const s = new EmptySample();
    s.setAudioData(new Float32Array([0.5, 0.25, 0.125]), 44_100);
    for (const rate of [0, -1, NaN]) {
        expect(
            () => s.resampleData(rate),
            `resampling to ${rate} Hz throws`
        ).toThrow();
    }
    // A refused resample leaves the sample alone
    expect([...s.getAudioData()]).toEqual([0.5, 0.25, 0.125]);
    expect(s.sampleRate).toBe(44_100);
});

test("a DLS file loaded without sample data doesn't copy its waves or warn about the ones it drops", () => {
    const long = new EmptySample();
    long.name = "long";
    long.setAudioData(new Float32Array(1_000_000).fill(0.5), 22_050);
    // An MS ADPCM wave, which core can't play and DLS keeps
    const adpcm = new EmptySample();
    adpcm.name = "adpcm";
    const adpcmFile = joinBytes(
        ascii("RIFF"),
        new Uint8Array(4),
        ascii("WAVEfmt "),
        new Uint8Array([20, 0, 0, 0]),
        // Mono, 22050 Hz, 11100 bytes per second, blocks of 256 bytes with 4 bits per point and 500 points
        new Uint8Array([2, 0, 1, 0, 0x22, 0x56, 0, 0, 0x5c, 0x2b, 0, 0]),
        new Uint8Array([0, 1, 4, 0, 2, 0, 0xf4, 1]),
        ascii("data"),
        new Uint8Array([0, 2, 0, 0]),
        new Uint8Array(512)
    );
    adpcm.setRawData(adpcmFile, 1000);
    adpcm.sampleRate = 22_050;
    const bank = new BasicSoundBank();
    bank.addSamples([long, adpcm]);
    const dls = bank.writeDLS();

    // Counts the bytes that typed arrays copy
    const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as {
        set(source: ArrayLike<number>, offset?: number): void;
        slice(start?: number, end?: number): ArrayLike<number>;
    };
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { set, slice } = typedArray;
    let copied = 0;
    typedArray.set = function (source, offset) {
        copied += source.length;
        // eslint-disable-next-line unicorn/no-this-outside-of-class -- It's the typed array the patched prototype method runs on
        set.call(this, source, offset);
    };
    typedArray.slice = function (start, end) {
        // eslint-disable-next-line unicorn/no-this-outside-of-class -- It's the typed array the patched prototype method runs on
        const copy = slice.call(this, start, end);
        copied += copy.length;
        return copy;
    };
    const warnings = new Array<string>();
    const warn = SpessaLog.warn.bind(SpessaLog);
    SpessaLog.warn = (...args: unknown[]) => {
        warnings.push(args.join(" "));
    };
    let empty: BasicSoundBank;
    try {
        empty = SoundBankLoader.fromArrayBuffer(dls, { sampleData: false });
    } finally {
        typedArray.set = set;
        typedArray.slice = slice;
        SpessaLog.warn = warn;
    }
    expect(copied, "copied bytes").toBeLessThan(10_000);
    expect(warnings).not.toContainEqual(
        expect.stringContaining("plays as silence")
    );

    const full = SoundBankLoader.fromArrayBuffer(dls);
    // The samples without data keep their parameters
    expect(full.samples).toMatchObject([
        { sampleLength: 1_000_000 },
        { sampleLength: 1000, sampleRate: 22_050 }
    ]);
    expect(empty.samples.map((s) => headerOf(s))).toEqual(
        full.samples.map((s) => headerOf(s))
    );
    expect(empty.samples.map((s) => s.hasData)).toEqual([false, false]);
});
