import {
    AudioFiles,
    BasicSample,
    BasicSoundBank,
    EmptySample,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import fs from "node:fs/promises";
import { joinBytes } from "./sfe_file_builder";

// Checks loading without sample data, loading with views, sample lengths and stored data
// Usage: tsx sample_data_test.ts <bank paths...> (SF2, SF3, SFe or DLS)

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

let failures = 0;
const check = (ok: boolean, message: string) => {
    if (ok) {
        return;
    }

    failures++;
    console.error("FAIL:", message);
};

const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

const throws = (f: () => unknown) => {
    try {
        f();
        return false;
    } catch {
        return true;
    }
};

const ascii = (text: string) =>
    new Uint8Array([...text].map((c) => c.charCodeAt(0)));

const describe = (s: BasicSample) =>
    [
        s.name,
        s.sampleRate,
        s.originalKey,
        s.pitchCorrection,
        s.loopStart,
        s.loopEnd,
        s.sampleType,
        s.linkedSample?.name,
        s.sampleLength
    ].join("|");

const write = (b: BasicSoundBank) =>
    new Uint8Array(b.writeSF2({ writeExtendedLimits: true }));

for (const path of process.argv.slice(2)) {
    const file = await fs.readFile(path);
    const buffer = file.buffer.slice(
        file.byteOffset,
        file.byteOffset + file.byteLength
    );
    const start = performance.now();
    const full = SoundBankLoader.fromArrayBuffer(buffer);
    const fullTime = performance.now() - start;
    const views = SoundBankLoader.fromArrayBuffer(buffer, {
        copySampleData: false
    });
    const viewTime = performance.now() - start - fullTime;
    const empty = SoundBankLoader.fromArrayBuffer(buffer, {
        sampleData: false
    });
    const emptyTime = performance.now() - start - fullTime - viewTime;

    // Same structure and order
    check(
        full.samples.length === empty.samples.length &&
            full.samples.length === views.samples.length,
        `${path}: sample counts differ`
    );
    check(
        full.presets.map((p) => p.name).join(",") ===
            empty.presets.map((p) => p.name).join(",") &&
            full.instruments.map((i) => i.name).join(",") ===
                empty.instruments.map((i) => i.name).join(","),
        `${path}: preset or instrument order differs`
    );

    let lengthMismatches = 0;
    let silentCount = 0;
    let longerStreams = 0;
    for (const [i, f] of full.samples.entries()) {
        const v = views.samples[i];
        const e = empty.samples[i];
        check(
            describe(f) === describe(e) && describe(f) === describe(v),
            `${path}: sample ${i} metadata differs: ${describe(f)} / ${describe(e)} / ${describe(v)}`
        );

        // Lengths known before decoding must match the decoded length
        const emptyLength = e.sampleLength;
        let decoded: Float32Array | undefined;
        try {
            decoded = f.getAudioData();
        } catch {
            silentCount++;
        }
        check(
            f.sampleLength === emptyLength,
            `${path}: ${f.name} no data length differs`
        );
        // Decoding cuts or fills to the length, so the length read from an SF3 stream is checked against
        // The stream itself. SFe stores its own lengths, which may differ from the stream on purpose.
        // A stream may decode to more points than its last page counts, those are dropped
        const raw = f.getRawData();
        if (
            decoded &&
            full.type === "sf2" &&
            raw &&
            AudioFiles.getFormat(raw) === "vorbis"
        ) {
            const streamLength = AudioFiles.decode(raw)[0].length;
            if (streamLength < f.sampleLength) {
                lengthMismatches++;
                if (lengthMismatches < 5)
                    console.error(
                        `${path}: ${f.name} length ${f.sampleLength}, the stream has ${streamLength}`
                    );
            } else if (streamLength > f.sampleLength) longerStreams++;
        }

        // Views decode the same
        check(
            decoded
                ? sameArray(v.getAudioData(), decoded)
                : throws(() => v.getAudioData()),
            `${path}: view data differs for ${f.name}`
        );

        // No data
        check(!e.hasData && f.hasData, `${path}: hasData wrong for ${f.name}`);
        check(
            throws(() => e.getAudioData()) && e.getRawData() === undefined,
            `${path}: reading a sample without data did not throw`
        );

        // The data moves without changes
        const rawData = f.getRawData();
        if (rawData instanceof Int16Array) e.setRawData(rawData);
        else if (rawData) e.setRawData(rawData, f.sampleLength);
        else e.setAudioData(f.getAudioData(), f.sampleRate);
    }
    check(
        lengthMismatches === 0,
        `${path}: ${lengthMismatches} length mismatches`
    );

    // Writing the copied, viewed and restored banks gives the same file
    const fullOut = write(full);
    check(
        sameArray(fullOut, write(views)),
        `${path}: view bank writes differently`
    );
    check(
        sameArray(fullOut, write(empty)),
        `${path}: restored bank writes differently`
    );

    // Release keeps the length
    const s = full.samples[0];
    const length = s.sampleLength;
    s.releaseData();
    check(
        !s.hasData && s.sampleLength === length,
        `${path}: releaseData lost the length`
    );

    if (silentCount > 0)
        console.info(`${path}: ${silentCount} samples can't be decoded`);
    if (longerStreams > 0)
        console.info(
            `${path}: ${longerStreams} streams decode to more points than their length`
        );
    console.info(
        `${path}: ${full.samples.length} samples, load ${fullTime.toFixed(0)} ms, views ${viewTime.toFixed(0)} ms, no data ${emptyTime.toFixed(0)} ms`
    );
}

// The audio of a file always has the given length
{
    const s = new EmptySample();
    const wav = new Uint8Array(
        AudioFiles.writeWAV([new Float32Array([0.5, 0.25, -1])], 44_100, {
            format: "s16le",
            normalizeAudio: false
        })
    );
    s.setRawData(wav, 2);
    check(
        sameArray(s.getAudioData(), [0.5, 0.25]) && s.sampleLength === 2,
        "longer data is not cut"
    );
    s.setRawData(wav, 3 + 8192);
    const filled = s.getAudioData();
    check(
        filled.length === 3 + 8192 &&
            filled[2] === -1 &&
            filled.subarray(3).every((v) => v === 0),
        "missing points are not zeros"
    );
    // There's no limit on how many points can be missing
    s.setRawData(wav, 3 + 100_000);
    const long = s.getAudioData();
    check(
        long.length === 3 + 100_000 &&
            long[2] === -1 &&
            long.subarray(3).every((v) => v === 0),
        "many missing points are not zeros"
    );
    // 16-bit points are as long as the sample, even with a length passed from JavaScript
    const untyped = s as unknown as {
        setRawData(points: Int16Array, sampleLength: number): void;
    };
    untyped.setRawData(new Int16Array([16_384, 8192, -32_768]), 3 + 8193);
    check(
        s.sampleLength === 3 && sameArray(s.getAudioData(), [0.5, 0.25, -1]),
        `16-bit points get a length other than their own (${s.sampleLength})`
    );
    s.setAudioData(new Float32Array(7), 22_050);
    check(
        s.sampleLength === 7 &&
            s.sampleRate === 22_050 &&
            s.getRawData() === undefined,
        "new audio does not replace the data and its length"
    );
}

// A failed decode is remembered until the sample gets new data
{
    const warnings = new Array<string>();
    const warn = SpessaLog.warn.bind(SpessaLog);
    SpessaLog.warn = (...args: unknown[]) => {
        warnings.push(args.join(" "));
    };
    const s = new EmptySample();
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3, 4]);
    s.setRawData(flac, 4);
    check(
        throws(() => s.getAudioData()) &&
            throws(() => s.getAudioData()) &&
            warnings.length === 1,
        `data that can't be decoded is decoded more than once (${warnings.length} warnings)`
    );
    s.setRawData(new Int16Array([16_384, 8192]));
    check(
        sameArray(s.getAudioData(), [0.5, 0.25]),
        "new data is not decoded after a failure"
    );
    s.setRawData(flac, 4);
    check(
        throws(() => s.getAudioData()) && warnings.length === 2,
        "new data that can't be decoded does not fail again"
    );
    SpessaLog.warn = warn;
}

// Resampling needs a rate to convert to
{
    const s = new EmptySample();
    s.setAudioData(new Float32Array([0.5, 0.25, 0.125]), 44_100);
    for (const rate of [0, -1, NaN]) {
        check(
            throws(() => s.resampleData(rate)),
            `resampling to ${rate} Hz did not throw`
        );
    }
    check(
        sameArray(s.getAudioData(), [0.5, 0.25, 0.125]) &&
            s.sampleRate === 44_100,
        "a refused resample changed the sample"
    );
}

// A DLS file loaded without sample data doesn't copy its waves, and doesn't warn about the waves it drops
{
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
    check(
        copied < 10_000,
        `a DLS file loaded without sample data copies ${copied} bytes of ${dls.byteLength}`
    );
    check(
        warnings.every((w) => !w.includes("plays as silence")),
        `a DLS file loaded without sample data warns about samples that play as silence (${warnings.join(", ")})`
    );

    const full = SoundBankLoader.fromArrayBuffer(dls);
    check(
        full.samples.length === 2 &&
            full.samples.every(
                (s, i) =>
                    describe(s) === describe(empty.samples[i]) &&
                    !empty.samples[i].hasData
            ) &&
            full.samples[0].sampleLength === 1_000_000 &&
            full.samples[1].sampleLength === 1000 &&
            full.samples[1].sampleRate === 22_050,
        `DLS samples loaded without data keep their parameters (${empty.samples.map((s) => describe(s)).join(", ")})`
    );
}

if (failures > 0) {
    console.error(`${failures} checks failed`);
    process.exit(1);
}
console.info("All sample data checks passed.");
