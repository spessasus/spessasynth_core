// Reading SFe files: form types, sample containers and addresses (SFe 4.0, sections 3 to 6)
import { spawnSync } from "node:child_process";
import {
    AudioFiles,
    type BasicSample,
    BasicSoundBank,
    GeneratorTypes,
    InterpolationTypes,
    Modulator,
    CustomCurve,
    ModulatorSource,
    type SoundBankLoadOptions,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { DownloadableSoundsSample } from "../../src/soundbank/downloadable_sounds/sample";
import { RIFFChunk } from "../../src/utils/riff_chunk";
import {
    check,
    finish,
    loudest,
    note,
    render,
    renderLeft
} from "../synth/sfe/sfe_test_utils";
import {
    buildTestFile,
    buildWAV,
    joinBytes,
    packContainers,
    type TestFileOptions,
    type TestSampleHeader
} from "./sfe_file_builder";

SpessaLog.setLogLevel(false, false, false);

const load = (
    options: TestFileOptions,
    loadOptions?: Partial<SoundBankLoadOptions>
) => SoundBankLoader.fromArrayBuffer(buildTestFile(options), loadOptions);

// Empty if it works
const errorOf = (run: () => unknown) => {
    try {
        run();
        return "";
    } catch (error) {
        return String(error);
    }
};

const loadError = (options: TestFileOptions) => errorOf(() => load(options));
const throws = (run: () => unknown) => errorOf(run) !== "";

const warningsOf = (run: () => unknown) => {
    const warnings = new Array<string>();
    const warn = SpessaLog.warn.bind(SpessaLog);
    SpessaLog.warn = (...args: unknown[]) => {
        warnings.push(args.join(" "));
    };
    run();
    SpessaLog.warn = warn;
    return warnings;
};

// Loads one sample per container
const loadContainers = (
    containers: Uint8Array[],
    header: Partial<TestSampleHeader> = {},
    loadOptions?: Partial<SoundBankLoadOptions>
) => {
    const { smpl, headers } = packContainers(containers);
    return load(
        { smpl, samples: headers.map((h) => ({ ...h, ...header })) },
        loadOptions
    ).samples;
};

const equals = (a: ArrayLike<number> | undefined, b: ArrayLike<number>) =>
    a?.length === b.length && Array.from(a).every((v, i) => v === b[i]);

// The format of the 16-bit points or the WAV file of a sample
const formatOf = (sample: BasicSample) => {
    const rawData = sample.getRawData();
    return rawData && AudioFiles.getFormat(rawData);
};

const bytesOf = (points: ArrayBufferView) =>
    new Uint8Array(points.buffer, points.byteOffset, points.byteLength);
const s16 = (...values: number[]) => bytesOf(new Int16Array(values));
const s32 = (...values: number[]) => bytesOf(new Int32Array(values));
const f32 = (...values: number[]) => bytesOf(new Float32Array(values));

const wav16 = buildWAV(1, 16, s16(0, 16_384, -32_768, 8192));
const wav16Points = [0, 0.5, -1, 0.25];
const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3, 4]);

// One second of a square wave as an Ogg Vorbis stream, made with ffmpeg
const encodeVorbis = (channels: number) => {
    const points = new Float32Array(44_100 * channels);
    for (let i = 0; i < points.length; i++) {
        // A square wave overshoots full scale when it is encoded
        points[i] = Math.floor(i / channels / 50) % 2 === 0 ? 1 : -1;
    }
    return spawnSync(
        "ffmpeg",
        [
            ..."-hide_banner -loglevel error -f f32le -ar 44100 -ac".split(" "),
            String(channels),
            ..."-i pipe:0 -c:a libvorbis -f ogg pipe:1".split(" ")
        ],
        {
            input: new Uint8Array(
                points.buffer,
                points.byteOffset,
                points.byteLength
            ),
            maxBuffer: 1e8
        }
    );
};

// Nothing has awaited the decoder yet. Decoding compressed data fails now like any other decode and is remembered,
// Since awaiting BasicSoundBank.ready is the caller's job. The error says so
const earlyFile = packContainers([flac]);
const early = load({ smpl: earlyFile.smpl, samples: earlyFile.headers });
const earlyError = errorOf(() => early.samples[0].getAudioData());
let earlyLosses = -1;
const earlyThrown = errorOf(() => {
    early.writeSF2();
    earlyLosses = early.getSF2Losses().silentSamples;
    early.presets[0].preload(60, 60);
});
const earlyEncoded = encodeVorbis(1);
const [earlyStream] =
    earlyEncoded.status === 0
        ? loadContainers([new Uint8Array(earlyEncoded.stdout)])
        : [];
const earlyStreamError = earlyStream
    ? errorOf(() => earlyStream.getAudioData())
    : "";
// WAV files don't need the decoder, and one that can't be decoded fails the same way
const stereoFile = packContainers([buildWAV(2, 16, s16(1, 2, 3, 4))]);
const stereo = load({ smpl: stereoFile.smpl, samples: stereoFile.headers });
let stereoLosses = -1;
let stereoError = "";
const stereoWarnings = warningsOf(() => {
    stereoError = errorOf(() => {
        stereo.writeSF2();
        stereo.writeDLS();
        stereoLosses = stereo.getSF2Losses().silentSamples;
    });
}).filter((w) => w.includes("decoding error"));
// The Ogg Vorbis decoder
await BasicSoundBank.ready;
check(
    earlyError.includes("BasicSoundBank.ready") &&
        earlyThrown === "" &&
        earlyLosses === 1,
    `before the decoder is ready, compressed data fails like any other, SF2 stores silence and the error names BasicSoundBank.ready (${earlyError})`
);
check(
    stereoError === "" && stereoLosses === 1 && stereoWarnings.length === 1,
    `so does a WAV file that can't be decoded, with one warning (${stereoError || stereoWarnings.length})`
);
if (earlyStream) {
    const stillFailed = throws(() => earlyStream.getAudioData());
    earlyStream.setRawData(
        earlyStream.getRawData() as Uint8Array,
        earlyStream.sampleLength
    );
    check(
        earlyStreamError.includes("BasicSoundBank.ready") &&
            stillFailed &&
            !throws(() => earlyStream.getAudioData()),
        "a stream decoded too early stays silent after the decoder is ready, until it gets new data"
    );
} else {
    console.info(
        "  ffmpeg with libvorbis was not found, a stream decoded too early isn't checked"
    );
}

console.info("Form types:");
{
    const { smpl, headers: samples } = packContainers([wav16]);
    const file = { smpl, samples };
    check(load(file).type === "sfe", "SFe4 with version 4 is an SFe file");
    check(
        load({ ...file, minor: 7 }).type === "sfe",
        "a higher minor version loads"
    );
    check(
        load({ ...file, magic: "RIFS" }).type === "sfe" &&
            equals(
                load({ ...file, magic: "RIFS" }).samples[0].getAudioData(),
                wav16Points
            ),
        "64-bit chunk sizes load"
    );
    for (const major of [2, 3, 5]) {
        check(
            loadError({ ...file, major }).includes(`SFe version ${major}.0`),
            `SFe4 with version ${major} is rejected`
        );
    }
    check(
        loadError({ ...file, form: "sfe4" }).includes("SFe4"),
        "the case of SFe4 matters, and the error names it"
    );
    const rom = load({
        ...file,
        info: [
            ["irom", new Uint8Array([0x52, 0x4f, 0x4d, 0])],
            ["iver", new Uint8Array([1, 0, 2, 0])]
        ]
    }).soundBankInfo;
    check(
        rom.romInfo === undefined && rom.romVersion === undefined,
        "the ROM chunks are ignored"
    );

    // Raw samples, as in SoundFont 2
    const raw = {
        smpl: new Uint8Array(400),
        samples: [{ start: 0, end: 100 }]
    };
    const isfe: [string, Uint8Array][] = [
        ["LIST", joinBytes(new Uint8Array([0x49, 0x53, 0x46, 0x65]))]
    ];
    for (const magic of ["RIFF", "RIFS"] as const) {
        check(
            load({ ...raw, magic, form: "sfen", info: isfe }).type === "sf2",
            `a ${magic} sfen file with an ISFe list is read as SoundFont 2`
        );
        check(
            loadError({ ...raw, magic, form: "sfen" }).includes("older"),
            `a ${magic} sfen file without it is refused as an old draft`
        );
    }
    check(
        load({ ...raw, form: "sfen", major: 2 }).type === "sf2",
        "sfen with a version below 4 is read as SoundFont 2"
    );
    check(
        load({ ...raw, magic: "RIFS", form: "sfbk" }).type === "sf2",
        "an sfbk file with 64-bit chunk sizes is read as SoundFont 2"
    );
}

console.info("WAV formats:");
{
    const formats: [string, Uint8Array, number[], string][] = [
        [
            "8-bit",
            buildWAV(1, 8, new Uint8Array([128, 255, 0])),
            [0, 127 / 128, -1],
            "u8"
        ],
        ["16-bit", wav16, wav16Points, "s16le"],
        [
            "24-bit",
            buildWAV(
                1,
                24,
                new Uint8Array([1, 0, 0, 255, 255, 255, 0, 0, 128])
            ),
            [1 / 8_388_608, -1 / 8_388_608, -1],
            "s24le"
        ],
        [
            "float",
            buildWAV(3, 32, f32(1.5, -2, NaN, Infinity)),
            [1.5, -2, 0, 0],
            "f32le"
        ]
    ];
    for (const [name, wav, points, format] of formats) {
        const [sample] = loadContainers([wav]);
        check(
            equals(sample.getAudioData(), points) &&
                formatOf(sample) === format,
            `${name} is decoded (${Array.from(sample.getAudioData()).join(", ")})`
        );
    }
    const [extensible] = loadContainers([
        buildWAV(3, 32, f32(0.25), { extensible: true })
    ]);
    check(
        equals(extensible.getAudioData(), [0.25]),
        "WAVE_FORMAT_EXTENSIBLE uses the format in SubFormat"
    );
    check(
        formats.every(([, wav]) => {
            const [sample] = loadContainers([wav]);
            return (
                equals(sample.getRawData(), wav) &&
                sample.getAudioData() !== undefined &&
                sample.releaseDecoded()
            );
        }),
        "the sample keeps the WAV file, and can decode it again"
    );
    const [rate] = loadContainers([wav16], { rate: 22_050 });
    check(rate.sampleRate === 22_050, "the rate inside the WAV is ignored");
    // The decoded audio of a large bank takes a lot of memory
    const packed = packContainers(formats.map(([, wav]) => wav));
    const converted = load({ smpl: packed.smpl, samples: packed.headers });
    converted.getSF2Losses();
    converted.writeSF2();
    converted.writeDLS();
    check(
        converted.samples.every((s) => !s.isDecoded),
        "counting the SF2 losses and writing SF2 or DLS keep no decoded copy"
    );
    const plain = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    const [plainSample] = plain.samples;
    const plainPoints = plainSample.getRawData();
    let plainDecodes = 0;
    const getPlayableAudio = plainSample.getPlayableAudio.bind(plainSample);
    plainSample.getPlayableAudio = () => {
        plainDecodes++;
        return getPlayableAudio();
    };
    const plainWritten = SoundBankLoader.fromArrayBuffer(
        plain.writeSF2()
    ).samples[0].getRawData();
    check(
        plainDecodes === 0 &&
            plainPoints instanceof Int16Array &&
            equals(plainWritten, plainPoints),
        `writeSF2 stores 16-bit points as they are, without decoding them (${plainDecodes} decodes)`
    );
    // Counting the losses keeps the audio that samples held before, and that audio is never lost
    const [floatSample] = plain.samples;
    floatSample.setAudioData(new Float32Array(1000).fill(0.5), 44_100);
    // The 8-bit one has to be converted for SF2
    const [heldSample] = converted.samples;
    heldSample.getAudioData();
    const heldLosses =
        plain.getSF2Losses().silentSamples +
        converted.getSF2Losses().silentSamples;
    check(
        heldLosses === 0 && floatSample.isDecoded && heldSample.isDecoded,
        `counting the SF2 losses keeps the audio that samples held before (${heldLosses} lost)`
    );
}

console.info("DLS samples:");
{
    const bank = load({
        ...packContainers([wav16]),
        samples: [{ start: 0, end: 52 }]
    });
    // Reads a wave of a DLS file. It has the same chunks as a WAV file
    const addWave = (wav: Uint8Array) => {
        const wave = RIFFChunk.write("wave", wav.subarray(12), false, true);
        wave.currentIndex = 0;
        DownloadableSoundsSample.read(RIFFChunk.read(wave)).toSFSample(bank);
        return bank.samples.at(-1)!;
    };
    const points = new Uint8Array([1, 2, 3, 0xfe, 0xff, 0xff]);
    const dls24 = addWave(buildWAV(1, 24, points));
    const decoded = dls24.getAudioData();
    check(
        dls24.releaseDecoded() && equals(dls24.getAudioData(), decoded),
        "a 24-bit DLS sample can be decoded again"
    );
    check(
        DownloadableSoundsSample.fromSFSample(dls24).sampleRate === 12_345,
        "a DLS sample made for writing keeps the rate"
    );
    addWave(buildWAV(1, 32, s32(0x1_23_00, -256)));
    addWave(buildWAV(6, 8, new Uint8Array([0x2a, 0x55])));
    const adpcm = buildWAV(2, 4, new Uint8Array(64));
    const adpcmWarnings = warningsOf(() => addWave(adpcm));
    const stereo = buildWAV(1, 16, s16(1, 2, 3, 4), { channels: 2 });
    addWave(stereo);
    const written = SoundBankLoader.fromArrayBuffer(bank.writeSFe()).samples;
    check(
        formatOf(written[1]) === "s24le" &&
            equals(written[1].getAudioData(), [
                0x03_02_01 / 0x80_00_00,
                -2 / 0x80_00_00
            ]),
        "a 24-bit DLS sample stays 24-bit in SFe"
    );
    check(
        formatOf(written[2]) === "f32le" &&
            equals(written[2].getAudioData(), [
                0x1_23_00 / 2 ** 31,
                -256 / 2 ** 31
            ]),
        "a 32-bit DLS sample is saved as floats"
    );
    check(
        formatOf(written[3]) === "s16le" &&
            equals(written[3].getAudioData(), [-32_256 / 32_768, -8 / 32_768]),
        "an A-law DLS sample is saved as 16-bit"
    );
    // The wave is the one of the DLS file, with the size of its RIFF chunk filled in
    const keepsWave = (sample: BasicSample, wav: Uint8Array) =>
        equals(sample.getRawData()?.subarray(12), wav.subarray(12)) &&
        AudioFiles.isCompressed(sample.getRawData()) &&
        throws(() => sample.getAudioData());
    check(
        [bank.samples[4], written[4]].every(
            (s) => keepsWave(s, adpcm) && s.sampleRate === 12_345
        ),
        "a DLS sample in a format core can't decode keeps its wave and its rate, and plays as silence"
    );
    check(
        adpcmWarnings.some((w) => w.includes("plays as silence")),
        `and it says so when it's loaded (${adpcmWarnings.join(", ")})`
    );
    check(
        [bank.samples[5], written[5]].every(
            (s) => keepsWave(s, stereo) && s.sampleLength === 2
        ),
        "and so does a stereo one"
    );
    // Like the waves of a damaged copy of a bank, which have zeros where the data chunk should be
    const formatOnly = buildWAV(1, 16, new Uint8Array(0)).subarray(
        0,
        12 + 8 + 16
    );
    check(
        addWave(formatOnly).sampleRate === 12_345,
        "a DLS sample whose wave has no data chunk keeps the rate of its fmt chunk"
    );
    const list = RIFFChunk.write("wave", adpcm.subarray(12), false, true);
    list.currentIndex = 0;
    const listParts = DownloadableSoundsSample.read(
        RIFFChunk.read(list)
    ).write();
    check(
        equals(joinBytes(...listParts), list),
        "a DLS wave that was read writes the same list again"
    );
    DownloadableSoundsSample.fromSFSample(bank.samples[0]).toSFSample(bank);
    const madeBack = bank.samples.at(-1)!;
    check(
        !throws(() => madeBack.getAudioData()) &&
            equals(madeBack.getAudioData(), bank.samples[0].getAudioData()),
        "and one made for writing turns back into the same sample"
    );
}

console.info("Empty samples:");
{
    const empty = load({
        form: "sfbk",
        smpl: new Uint8Array(8),
        samples: [
            { start: 2, end: 2 },
            // An SF3 stream without any data
            { start: 0, end: 0, type: 0x11 }
        ]
    });
    const file = empty.writeSFe();
    const warnings = warningsOf(() => SoundBankLoader.fromArrayBuffer(file));
    const [points, stream] = SoundBankLoader.fromArrayBuffer(file).samples;
    check(
        warnings.length === 0 &&
            points.sampleLength === 0 &&
            formatOf(points) === "s16le" &&
            stream.sampleLength === 0 &&
            stream.getRawData()?.length === 0 &&
            AudioFiles.isCompressed(stream.getRawData()),
        `in SFe, 16-bit points become a WAV file without points, and the SF3 stream stays empty (${warnings.join(", ")})`
    );
    const peak = loudest(await renderLeft(empty, note(0, 1, 60), 0.5), 0, 0.5);
    check(peak === 0, `and don't play (${peak})`);
    // Such a sample can be a key that ends another note of its exclusive class.
    // A sample that is played as silence starts no voice, but its zone still does that (SFe 4.0, section 6.3)
    for (const [name, silent, data] of [
        ["without points", { start: 5, end: 5 }, undefined],
        ["with a rate of 0", { start: 0, end: 44_000, rate: 0 }, undefined],
        // With a length, so the voice tries to decode it
        ["that can't be decoded", { start: 0, end: 100 }, flac]
    ] as const) {
        const mute = load({
            form: "sfbk",
            smpl: s16(...new Array<number>(44_100).fill(16_384)),
            samples: [{ start: 0, end: 44_000 }, silent]
        });
        if (data) mute.samples[1].setRawData(data, 100);
        const [long, short] = mute.instruments[0].zones;
        for (const [zone, key] of [
            [long, 60],
            [short, 62]
        ] as const) {
            zone.keyRange = { min: key, max: key };
            zone.setGenerator(GeneratorTypes.exclusiveClass, 1);
        }
        const stopped = await render(
            mute,
            [...note(0, 1, 60), ...note(0.2, 0.3, 62)],
            0.6
        );
        check(
            stopped.left[4410] !== 0 &&
                stopped.left.slice(-441).every((v) => v === 0) &&
                stopped.voicesAtEnd === 0,
            `a sample ${name} still ends other notes of its exclusive class`
        );
    }
}

console.info("WAV formats that SFe doesn't list:");
{
    // A reader may decode them (section 6.3), and a writer converts what it can decode to a format that SFe lists
    const unlisted: [string, Uint8Array, string, number[]][] = [
        [
            "32-bit integers",
            buildWAV(1, 32, s32(2 ** 30, -(2 ** 31))),
            "f32le",
            [0.5, -1]
        ],
        [
            "64-bit floats",
            buildWAV(3, 64, bytesOf(new Float64Array([0.25, -1]))),
            "f32le",
            [0.25, -1]
        ],
        [
            "A-law",
            buildWAV(6, 8, new Uint8Array([0xd5, 0x2a])),
            "s16le",
            [8 / 32_768, -32_256 / 32_768]
        ]
    ];
    const bank = load({
        ...packContainers(unlisted.map(([, c]) => c)),
        samples: packContainers(unlisted.map(([, c]) => c)).headers.map(
            (h) => ({ ...h, length: 2 })
        )
    });
    const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe()).samples;
    for (const [i, [name, , format, points]] of unlisted.entries()) {
        check(
            equals(bank.samples[i].getAudioData(), points) &&
                formatOf(saved[i]) === format &&
                equals(saved[i].getAudioData(), points),
            `${name} play, and SFe saves them as ${formatOf(saved[i])}`
        );
    }
}

console.info("Samples that play as silence:");
{
    const bad: [string, Uint8Array][] = [
        ["stereo", buildWAV(1, 16, s16(1, 2, 3, 4), { channels: 2 })],
        ["FLAC", new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0])],
        ["raw data", s16(9000, 9000, 9000, 9000, 9000, 9000, 9000, 9000)],
        ["a broken Ogg stream", new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2])]
    ];
    const samples = loadContainers([wav16, ...bad.map(([, b]) => b), wav16], {
        length: 4,
        loopStart: 1,
        loopEnd: 0xff_ff_ff_ff
    });
    for (const [i, [name]] of bad.entries()) {
        check(
            throws(() => samples[i + 1].getAudioData()),
            `${name} can't be decoded`
        );
    }
    check(
        [samples[0], samples.at(-1)!].every((s) =>
            equals(s.getAudioData(), wav16Points)
        ),
        "the samples around them still play"
    );
    const sf3Warnings = warningsOf(() =>
        load({
            form: "sfbk",
            smpl: flac,
            samples: [{ start: 0, end: flac.length, type: 0x11 }]
        })
    );
    check(
        sf3Warnings.some((w) => w.includes("plays as silence")),
        `an SF3 sample whose length core can't read says so when it's loaded (${sf3Warnings.join(", ")})`
    );
    // ADPCM, with a length in its fact chunk: "fact", a size of 4 and 100 points
    const adpcmWave = buildWAV(2, 4, new Uint8Array(64), {
        before: new Uint8Array([
            0x66, 0x61, 0x63, 0x74, 4, 0, 0, 0, 100, 0, 0, 0
        ])
    });
    const knownLengthWarnings = [
        warningsOf(() =>
            load({
                form: "sfbk",
                smpl: adpcmWave,
                samples: [{ start: 0, end: adpcmWave.length, type: 0x11 }]
            })
        ),
        warningsOf(() =>
            load({
                smpl: adpcmWave,
                samples: [{ start: 0, end: adpcmWave.length }]
            })
        )
    ];
    check(
        knownLengthWarnings.every((w) =>
            w.some((m) => m.includes("plays as silence"))
        ),
        `an SF3 or SFe sample in a format core can't play says so when it's loaded, even with a length (${knownLengthWarnings.flat().join(", ")})`
    );
    // The data is dropped right after loading, on purpose
    const withoutDataWarnings = [adpcmWave, flac].map((smpl) =>
        warningsOf(() =>
            load(
                {
                    form: "sfbk",
                    smpl,
                    samples: [{ start: 0, end: smpl.length, type: 0x11 }]
                },
                { sampleData: false }
            )
        )
    );
    check(
        withoutDataWarnings.every((w) =>
            w.every((m) => !m.includes("plays as silence"))
        ),
        `but not when the bank is loaded without sample data (${withoutDataWarnings.flat().join(", ")})`
    );
    check(
        errorOf(() => AudioFiles.decode(flac)).endsWith(
            "Invalid or unsupported compressed data."
        ),
        "the error for FLAC doesn't name Ogg Vorbis"
    );

    // Later versions of the format may be able to play them, so they survive opening and saving
    const bank = load({
        ...packContainers([wav16, ...bad.map(([, b]) => b)]),
        samples: packContainers([wav16, ...bad.map(([, b]) => b)]).headers.map(
            (h) => ({ ...h, length: 4, loopStart: 1, loopEnd: 5000 })
        )
    });
    const kept = (samples: BasicSample[]) =>
        bad.every(
            ([, container], i) =>
                equals(samples[i + 1].getRawData(), container) &&
                samples[i + 1].sampleLength === 4 &&
                samples[i + 1].loopEnd === 5000
        );
    check(kept(bank.samples), "the samples that can't be played are kept");
    const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
    check(kept(saved.samples), "and written back unchanged to SFe");
    const versionOf = (file: Uint8Array) =>
        file[Buffer.from(file).indexOf("ifil") + 8];
    // The SF3 flag allows any kind of compression, so another player may be able to decode them
    const sf3File = new Uint8Array(saved.writeSF3());
    const asSF3 = SoundBankLoader.fromArrayBuffer(sf3File.buffer).samples;
    check(
        bad.every(
            ([, container], i) =>
                equals(asSF3[i + 1].getRawData(), container) &&
                AudioFiles.isCompressed(asSF3[i + 1].getRawData())
        ) && versionOf(sf3File) === 3,
        `and SF3 gets them unchanged too, marked as compressed (version ${versionOf(sf3File)})`
    );
    const sf2File = new Uint8Array(saved.writeSF2());
    const asSF2 = SoundBankLoader.fromArrayBuffer(sf2File.buffer).samples;
    const losses = saved.getSF2Losses();
    check(
        asSF2.every(
            (s, i) =>
                i === 0 ||
                (equals(s.getAudioData(), [0]) &&
                    s.loopStart === 0 &&
                    s.loopEnd === 0)
        ) &&
            versionOf(sf2File) === 2 &&
            losses.silentSamples === bad.length &&
            losses.sampleFormats === 0,
        `while SF2 gets one silent point for each, counted as a loss (version ${versionOf(sf2File)}, ${losses.silentSamples} counted)`
    );
    const again = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
    const tries = warningsOf(() => {
        again.getSF2Losses();
        again.writeSF2();
        again.writeSF2();
    }).filter((w) => w.startsWith("Sample decoding error")).length;
    check(
        tries === bad.length,
        `each of them is decoded once until it gets new data (${tries} tries)`
    );
    const [{ zones }] = saved.instruments;
    for (const z of zones) z.setGenerator(GeneratorTypes.sampleModes, 1);
    const dls = SoundBankLoader.fromArrayBuffer(saved.writeDLS());
    // DLS carries 16-bit PCM, so the stereo wave is kept with its loop
    const keptStereo = (s: BasicSample) => {
        const info = AudioFiles.inspect(s.getRawData() ?? new Uint8Array(0));
        return (
            info.kind === "wav" &&
            info.channels === 2 &&
            equals(info.data, s16(1, 2, 3, 4))
        );
    };
    check(
        dls.samples.every(
            (s, i) =>
                i === 0 ||
                (i === 1
                    ? keptStereo(s)
                    : equals(s.getAudioData(), [0]) && s.loopEnd === 0)
        ) &&
            dls.instruments[0].zones.every(
                (z, i) =>
                    z.getGenerator(GeneratorTypes.sampleModes, 0) ===
                    (i < 2 ? 1 : 0)
            ),
        "and DLS gets silence without a loop, except for the stereo wave that it keeps"
    );

    const { smpl, headers } = packContainers([wav16, wav16]);
    const outsideBank = load({
        smpl,
        samples: [
            headers[0],
            { start: headers[1].start, end: headers[1].end + 1 },
            { start: headers[1].end, end: headers[1].start },
            { ...headers[1], rate: 0 }
        ]
    });
    const outside = outsideBank.samples;
    check(
        [
            outside,
            SoundBankLoader.fromArrayBuffer(outsideBank.writeSFe()).samples
        ].every((samples) =>
            samples
                .slice(1, 3)
                .every(
                    (s) =>
                        s.getRawData()?.length === 0 &&
                        s.sampleLength === 0 &&
                        throws(() => s.getAudioData())
                )
        ),
        "a container outside the smpl chunk becomes empty and plays as silence, also when saved again"
    );
    check(
        equals(outside[3].getAudioData(), wav16Points) &&
            outside[3].sampleRate === 0,
        "a sample with a rate of 0 keeps its data"
    );
    // SoundFont 2 doesn't allow a rate of 0 (section 7.10), so SF2 and SF3 get silence, which is how it plays
    const [sfeZero, sf2Zero, sf3Zero] = [
        outsideBank.writeSFe(),
        outsideBank.writeSF2(),
        outsideBank.writeSF3()
    ].map((file) => SoundBankLoader.fromArrayBuffer(file).samples[3]);
    const zeroLosses = outsideBank.getSF2Losses();
    check(
        equals(sfeZero.getAudioData(), wav16Points) && sfeZero.sampleRate === 0,
        "SFe keeps it as it is"
    );
    check(
        [sf2Zero, sf3Zero].every(
            (s) =>
                equals(s.getAudioData(), [0]) &&
                s.sampleRate === 44_100 &&
                s.loopEnd === 0
        ) && zeroLosses.silentSamples === 3,
        `SF2 and SF3 get one silent point with a rate of 44100 (${sf2Zero.sampleRate}, ${sf3Zero.sampleRate}), counted as lost (${zeroLosses.silentSamples} of 3 silent)`
    );
    check(
        equals(outside[0].getAudioData(), wav16Points),
        "the other sample still plays"
    );

    // The budget takes the size of a sample from its voice, so nothing decodes when a cached note plays again
    const edited = load({ smpl, samples: headers });
    const [first] = edited.samples;
    first.setAudioData(new Float32Array(1000).fill(0.5), 44_100);
    const synth = new SpessaSynthProcessor(44_100, {
        decodedSampleBudget: 1024 * 1024
    });
    synth.soundBankManager.addSoundBank(edited, "main");
    synth.noteOn(0, 60, 100);
    first.setRawData(flac, 1000);
    check(
        !throws(() => synth.noteOn(0, 60, 100)),
        "with a decoded sample budget, a cached note doesn't throw after its sample got data that can't be decoded"
    );
}

console.info("Containers:");
{
    const [cut] = loadContainers([
        buildWAV(1, 16, new Uint8Array([0, 64, 0, 32, 7]))
    ]);
    check(
        equals(cut.getAudioData(), [0.5, 0.25]),
        "an incomplete last point is ignored"
    );
    const [long] = loadContainers([
        buildWAV(1, 16, s16(16_384), { dataSize: 0xff_ff_ff_ff })
    ]);
    check(
        equals(long.getAudioData(), [0.5]),
        "data past the end of the container ends there"
    );
    const junk = new Uint8Array([
        0x6a, 0x75, 0x6e, 0x6b, 3, 0, 0, 0, 1, 2, 3, 0
    ]);
    const [extra] = loadContainers([
        buildWAV(1, 16, s16(16_384), { before: junk })
    ]);
    check(equals(extra.getAudioData(), [0.5]), "other chunks are skipped");

    const odd = load({
        smpl: joinBytes(new Uint8Array(3), wav16),
        samples: [
            { start: 3, end: 3 + wav16.length },
            { start: 3, end: 3 + wav16.length, loopStart: 2 }
        ]
    }).samples;
    check(
        odd.every((s) => equals(s.getAudioData(), wav16Points)),
        "an odd offset works, and two headers may share a container"
    );
    const view = load(
        {
            smpl: joinBytes(new Uint8Array(3), wav16),
            samples: [{ start: 3, end: 3 + wav16.length }]
        },
        { copySampleData: false }
    ).samples[0];
    check(
        equals(view.getAudioData(), wav16Points),
        "an odd offset works without copying"
    );
    const [loops] = loadContainers([wav16], {
        loopStart: 2,
        loopEnd: 900,
        type: 0x80_11
    });
    check(
        loops.loopStart === 2 && loops.loopEnd === 900,
        "loop points count from the first point and are kept past the end"
    );
    check(
        loops.sampleType === 1 && equals(loops.getAudioData(), wav16Points),
        "bits 4 and 15 of the sample type are ignored"
    );
}

console.info("xdta:");
{
    const { smpl, headers } = packContainers([wav16, wav16]);
    const high = 0x1_00_00_00_00;
    const far = load({
        smpl,
        xdta: "sound",
        samples: [
            headers[0],
            { start: headers[1].start + high, end: headers[1].end + high }
        ]
    }).samples;
    check(
        equals(far[0].getAudioData(), wav16Points) &&
            (far[1].getRawData()?.length ?? 0) === 0,
        "the top 32 bits of the addresses are used"
    );
    check(
        loadError({ smpl, samples: headers, xdta: "none" }).includes("xdta"),
        "an SFe file without xdta is rejected"
    );
    const lengthsFile = {
        smpl,
        samples: [2, 6, 4 + 8193].map((length) => ({ ...headers[0], length }))
    };
    const lengths = load(lengthsFile);
    for (const bank of [
        lengths,
        SoundBankLoader.fromArrayBuffer(lengths.writeSFe())
    ]) {
        const [short, long, far] = bank.samples;
        check(
            equals(short.getAudioData(), wav16Points.slice(0, 2)) &&
                equals(long.getAudioData(), [...wav16Points, 0, 0]) &&
                equals(far.getAudioData(), [
                    ...wav16Points,
                    ...new Array<number>(8193).fill(0)
                ]) &&
                short.sampleLength === 2 &&
                long.sampleLength === 6,
            `samples are cut or filled to their length, with any number of missing points (${bank.samples.map((s) => s.sampleLength).join(", ")})`
        );
    }
    const lost = load(lengthsFile).getSF2Losses().silentSamples;
    check(lost === 0, `and none of them is a loss in SF2 (${lost})`);
    // SF3 has no sample length for compressed data, but these are PCM, so they become 16-bit points with every point
    const [sf3Short, sf3Long, sf3Far] = SoundBankLoader.fromArrayBuffer(
        lengths.writeSF3()
    ).samples;
    check(
        sf3Short.getRawData() instanceof Int16Array &&
            equals(sf3Short.getAudioData(), wav16Points.slice(0, 2)) &&
            equals(sf3Long.getAudioData(), [...wav16Points, 0, 0]) &&
            sf3Far.getRawData() instanceof Int16Array &&
            sf3Far.sampleLength === 4 + 8193,
        `SF3 converts all of them to their length (lengths ${[sf3Short, sf3Long, sf3Far].map((s) => s.sampleLength).join(", ")})`
    );
    // A 24-bit sample that misses points only loses its precision in SF2
    const short24 = packContainers([buildWAV(1, 24, new Uint8Array(30))]);
    const short24Bank = load({
        smpl: short24.smpl,
        samples: short24.headers.map((header) => ({
            ...header,
            length: 10 + 8193
        }))
    });
    const short24Losses = short24Bank.getSF2Losses();
    check(
        short24Losses.sampleFormats === 1 && short24Losses.silentSamples === 0,
        `a 24-bit sample that misses points loses its precision in SF2 (${short24Losses.sampleFormats} formats, ${short24Losses.silentSamples} silent)`
    );
    // One that SF2 stores as silence loses everything, not its precision
    short24Bank.samples[0].sampleRate = 0;
    const silent24Losses = short24Bank.getSF2Losses();
    check(
        silent24Losses.sampleFormats === 0 &&
            silent24Losses.silentSamples === 1,
        `a 24-bit sample stored as silence counts once, as silence (${silent24Losses.sampleFormats} formats, ${silent24Losses.silentSamples} silent)`
    );
    // A sample without data is the only one that SFe stores as silence
    const released = load(lengthsFile);
    released.samples[0].releaseData();
    // This loop would point past the one silent point
    released.samples[0].loopStart = 2;
    released.samples[0].loopEnd = 8;
    const releasedBank = SoundBankLoader.fromArrayBuffer(released.writeSFe());
    const [releasedBack] = releasedBank.samples;
    const [releasedSF2] = SoundBankLoader.fromArrayBuffer(
        releasedBank.writeSF2()
    ).samples;
    check(
        releasedBack.sampleLength === 1 &&
            equals(releasedBack.getAudioData(), [0]) &&
            releasedBack.loopEnd === 0 &&
            releasedSF2.loopEnd === 0,
        `SFe stores it as one silent point with a length of 1 and no loop, so SF2 gets no loop later (length ${releasedBack.sampleLength}, loop end ${releasedBack.loopEnd}, ${releasedSF2.loopEnd} in SF2)`
    );
    const onePoint = load(lengthsFile);
    const [single] = onePoint.samples;
    single.setRawData(new Int16Array([8192]));
    single.loopStart = 0;
    single.loopEnd = 1;
    const [singleBack] = SoundBankLoader.fromArrayBuffer(
        onePoint.writeSF2()
    ).samples;
    check(
        singleBack.loopEnd === 1 && equals(singleBack.getAudioData(), [0.25]),
        `a real sample of one point keeps its loop in SF2 (${singleBack.loopStart} to ${singleBack.loopEnd})`
    );
    check(
        loadError({ smpl, samples: headers, xdta: "unsound" }).includes("xdta"),
        "an unsound xdta rejects an SFe file"
    );
    check(
        loadError({
            magic: "RIFS",
            smpl,
            samples: headers,
            xdta: "unsound"
        }).includes("xdta"),
        "and one with 64-bit chunk sizes"
    );
    check(
        load({
            form: "sfbk",
            smpl: new Uint8Array(400),
            samples: [{ start: 0, end: 100 }],
            xdta: "unsound"
        }).samples[0].sampleLength === 100,
        "and is ignored in an SF2 file"
    );
    for (const form of ["SFe4", "sfbk"]) {
        const [left, right] = load({
            form,
            xdta: "sound",
            smpl: form === "SFe4" ? smpl : new Uint8Array(400),
            samples: [
                {
                    ...headers[0],
                    name: "a name of 30 characters, left",
                    type: 4,
                    link: 1
                },
                { ...headers[1], name: "right", type: 2, link: 0 }
            ]
        }).samples;
        check(
            left.linkedSample === right &&
                right.linkedSample === left &&
                left.name === "a name of 30 characters, left",
            `a stereo pair stays linked in an ${form} file with xdta`
        );
    }
}

console.info("SoundFont 2 samples:");
{
    const smpl = s16(...new Array<number>(200).fill(16_384));
    const samples = load({
        form: "sfbk",
        smpl,
        // Right after smpl, so reading past the end of the sample would find it
        sm24: new Uint8Array(200).fill(1),
        samples: [
            { start: 0, end: 50 },
            { start: 50, end: 100, type: 0x80_01 },
            { start: 100, end: 150, loopStart: 90, loopEnd: 1000 },
            { start: 150, end: 200, rate: 0 }
        ]
    }).samples;
    check(samples[0].getAudioData()[0] === 0.5, "a normal sample plays");
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3, 4]);
    const sf3 = load({
        form: "sfbk",
        smpl: flac,
        samples: [{ start: 0, end: flac.length, type: 0x11 }]
    });
    const [again] = SoundBankLoader.fromArrayBuffer(sf3.writeSF3()).samples;
    check(
        equals(again.getRawData(), flac) &&
            AudioFiles.isCompressed(again.getRawData()),
        "an SF3 sample that isn't Ogg Vorbis, such as FLAC, is written back unchanged"
    );
    check(samples[1].getAudioData()[0] === 0.5, "a ROM sample plays");
    check(
        samples[2].loopStart === 0 && samples[2].loopEnd === 900,
        "a loop start before the sample is 0, a loop end past it is kept"
    );
    const bank = load({
        form: "sfbk",
        smpl,
        samples: [{ start: 0, end: 50, rate: 0 }]
    });
    const peak = loudest(await renderLeft(bank, note(0, 1, 60), 0.5), 0, 0.5);
    check(peak === 0, `a sample with a rate of 0 plays as silence (${peak})`);
    // Otherwise the release ends the voice
    const [zone] = bank.instruments[0].zones;
    zone.setGenerator(GeneratorTypes.ignoreNoteOff, 1);
    const ended = await render(
        bank,
        [
            {
                time: 0,
                run: (s) => {
                    s.setSystemParameter(
                        "interpolationType",
                        InterpolationTypes.nearestNeighbor
                    );
                }
            },
            ...note(0, 0.1, 60)
        ],
        0.5
    );
    zone.setGenerator(GeneratorTypes.ignoreNoteOff, 0);
    check(
        ended.voicesAtEnd === 0,
        "and it leaves no voice with any interpolation"
    );
    const length = bank.samples[0].sampleLength;
    bank.samples[0].resampleData(44_100);
    check(
        bank.samples[0].sampleRate === 0 &&
            bank.samples[0].sampleLength === length,
        "and it is not resampled"
    );
    // SF2 can't store the rate, see "Samples that play as silence"
    const [saved] = SoundBankLoader.fromArrayBuffer(bank.writeSFe()).samples;
    check(
        saved.sampleRate === 0 && saved.getAudioData()[0] === 0.5,
        "and saving it as SFe keeps its data"
    );
}

console.info("Damaged samples:");
{
    const bank = load({
        form: "sfbk",
        smpl: new Uint8Array(400),
        samples: [{ start: 0, end: 10 }]
    });
    bank.samples[0].setAudioData(new Float32Array([0, NaN, 0.5]), 44_100);
    for (const file of [bank.writeSFe(), bank.writeSF2(), bank.writeDLS()]) {
        const points =
            SoundBankLoader.fromArrayBuffer(file).samples[0].getAudioData();
        check(equals(points, [0, 0, 0.5]), "NaN is saved as silence");
    }

    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3, 4]);
    const kept = load({
        smpl: flac,
        samples: [{ start: 0, end: flac.length }]
    });
    kept.samples[0].resampleData(22_050);
    check(
        equals(
            SoundBankLoader.fromArrayBuffer(
                kept.writeSFe()
            ).samples[0].getRawData(),
            flac
        ),
        "resampling a sample core can't play keeps its data"
    );
    const outside = load({
        smpl: flac,
        samples: [{ start: 0, end: 100, rate: 192_000 }]
    });
    const { sampleRate } = SoundBankLoader.fromArrayBuffer(outside.writeSF2())
        .samples[0];
    check(
        sampleRate <= 50_000,
        `a sample without data gets a rate that SF2 allows (${sampleRate})`
    );
}

{
    // A loop end of 0xFFFFFFFF means the end of the sample, and it must not wrap around in SF2
    const { smpl, headers } = packContainers([wav16, wav16]);
    const bank = load({
        smpl,
        samples: [
            headers[0],
            { ...headers[1], loopStart: 1, loopEnd: 0xff_ff_ff_ff }
        ]
    });
    const again = SoundBankLoader.fromArrayBuffer(bank.writeSF2()).samples[1];
    check(
        again.loopStart === 1 && again.loopEnd > wav16Points.length,
        `a loop end past the file stays past the sample (${again.loopEnd})`
    );
}

console.info("The log groups:");
{
    let open = 0;
    const original = {
        group: SpessaLog.group.bind(SpessaLog),
        groupCollapsed: SpessaLog.groupCollapsed.bind(SpessaLog),
        groupEnd: SpessaLog.groupEnd.bind(SpessaLog)
    };
    SpessaLog.group = SpessaLog.groupCollapsed = () => {
        open++;
    };
    SpessaLog.groupEnd = () => {
        open--;
    };
    const { smpl, headers: samples } = packContainers([wav16]);
    const file = { smpl, samples };
    load(file).writeDLS();
    const afterDLS = open;
    open = 0;
    loadError({ ...file, form: "sfe4" });
    loadError({ ...file, info: [["DMOD", new Uint8Array(10)]] });
    // More curves than the chunk holds
    loadError({ ...file, info: [["CURV", new Uint8Array([99, 0, 0, 0])]] });
    const afterErrors = open;
    open = 0;
    const saved = load(file);
    const { globalZone } = saved.instruments[0];
    // More modulators than 16-bit indices allow
    for (let i = 0; i < 66_000; i++)
        globalZone.addModulators(
            new Modulator(
                new ModulatorSource(),
                new ModulatorSource(),
                GeneratorTypes.pan,
                1
            )
        );
    // A custom curve that is not in the bank
    const curved = load(file);
    const source = new ModulatorSource(
        0,
        new CustomCurve(
            [
                { x: 0, y: 0 },
                { x: 16_384, y: 16_384 }
            ],
            "not in the bank"
        )
    );
    curved.instruments[0].globalZone.addModulators(
        new Modulator(source, new ModulatorSource(), GeneratorTypes.pan, 1)
    );
    const unsavable = [
        errorOf(() => saved.writeSF2({ writeExtendedLimits: false })),
        errorOf(() => curved.writeSFe())
    ];
    Object.assign(SpessaLog, original);
    check(
        unsavable.every((error) => error !== ""),
        `the banks can't be saved (${unsavable.join(", ")})`
    );
    check(open === 0, `failing to save a file closes them (${open} open)`);
    // The library treats a sample without data like one that can't be decoded
    const noData = load(file, { sampleData: false });
    let noDataError = "";
    const noDataWarnings = warningsOf(() => {
        noDataError = errorOf(() => {
            noData.writeSF2();
            noData.writeDLS();
            noData.writeSFe();
        });
    }).filter((w) => w.includes("has no audio data"));
    const noDataLosses = noData.getSF2Losses().silentSamples;
    check(
        noDataError === "" &&
            noDataWarnings.length === noData.samples.length &&
            noDataLosses === noData.samples.length &&
            errorOf(() => noData.samples[0].getAudioData()).includes(
                "has no audio data"
            ),
        `a bank loaded without sample data is written as silence, with one warning and one loss per sample (${noDataError || `${noDataWarnings.length} warnings, ${noDataLosses} losses`})`
    );
    // Counting the losses only asks, so it logs nothing for samples that have no data on purpose.
    // Releasing the data makes the samples log again when they are used
    const quiet = load(file, { sampleData: false });
    let quietLosses = -1;
    const quietWarnings = warningsOf(() => {
        quietLosses = quiet.getSF2Losses().silentSamples;
        quiet.samples[0].releaseData();
        quiet.getSF2Losses();
    }).filter((w) => w.includes("has no audio data")).length;
    check(
        quietWarnings === 0 && quietLosses === quiet.samples.length,
        `counting the losses of a bank without sample data logs nothing (${quietWarnings} warnings, ${quietLosses} losses)`
    );
    check(afterDLS === 0, `writing a DLS file closes them (${afterDLS} open)`);
    check(
        afterErrors === 0,
        `rejecting a file closes them (${afterErrors} open)`
    );
}

console.info("Loops of silent samples:");
{
    // A broken SF3 stream, which plays as silence, and a real sample of one point, whose playback SFe leaves open
    const silent = load({
        form: "sfbk",
        smpl: new Uint8Array(400),
        samples: [
            { start: 0, end: 50, loopStart: 10, loopEnd: 40, type: 0x11 },
            { start: 100, end: 101, loopStart: 100, loopEnd: 140 }
        ]
    });
    const { zones } = silent.instruments[0];
    for (const zone of zones) zone.setGenerator(GeneratorTypes.sampleModes, 1);
    const [broken, point] = SoundBankLoader.fromArrayBuffer(
        silent.writeSF2()
    ).samples;
    check(
        broken.sampleLength === 1 &&
            broken.loopStart === 0 &&
            broken.loopEnd === 0,
        "SF2 gets one silent point without a loop, a loop could play the next sample"
    );
    check(
        point.sampleLength === 1 &&
            point.loopStart === 0 &&
            point.loopEnd === 40,
        `the real sample of one point keeps its loop (${point.loopStart} to ${point.loopEnd})`
    );
    const dls = SoundBankLoader.fromArrayBuffer(silent.writeDLS());
    check(
        dls.samples[0].loopEnd === 0 &&
            dls.instruments[0].zones[0].getGenerator(
                GeneratorTypes.sampleModes,
                0
            ) === 0 &&
            dls.samples[1].loopEnd === 40,
        `DLS gets no loop for the silent one either, the other keeps it (${dls.samples[1].loopEnd})`
    );
}

console.info("ROM samples:");
{
    // A mono and a right sample with the ROM flag
    const bank = load({
        form: "sfbk",
        smpl: new Uint8Array(400),
        samples: [
            { start: 0, end: 50 },
            { start: 60, end: 100, type: 0x80_01 },
            { start: 60, end: 100, type: 0x80_02 }
        ]
    });
    const types = (file: ArrayBuffer) =>
        SoundBankLoader.fromArrayBuffer(file).samples.map((s) => s.sampleType);
    check(
        types(bank.writeSF2()).join(",") === "1,32769,32770",
        "SF2 keeps the flag, so other players still skip them"
    );
    const sfe = SoundBankLoader.fromArrayBuffer(bank.writeSFe()).samples;
    check(
        sfe.every((s) => s.sampleType === 1 && !s.linkedSample),
        "SFe does not get the flag or a wrong link"
    );
}

console.info("The log:");
{
    const warnings = warningsOf(() =>
        load({ smpl: wav16, samples: [{ start: 0, end: wav16.length }] })
    );
    check(
        warnings.length === 0,
        `a valid bank loads without warnings (${warnings.join(", ")})`
    );
}

console.info("Loading without sample data:");
{
    const containers = [
        buildWAV(1, 8, new Uint8Array(33)),
        wav16,
        buildWAV(1, 24, new Uint8Array(31)),
        buildWAV(3, 32, f32(1, 2, 3)),
        buildWAV(1, 32, new Uint8Array(16))
    ];
    const full = loadContainers(containers);
    const empty = loadContainers(containers, {}, { sampleData: false });
    check(
        empty.every(
            (s, i) => !s.hasData && s.sampleLength === full[i].sampleLength
        ),
        `every sample has the same length (${empty.map((s) => s.sampleLength).join(", ")})`
    );
}

console.info("Ogg Vorbis:");
{
    const mono = encodeVorbis(1);
    if (mono.error || mono.status !== 0) {
        console.info("  ffmpeg with libvorbis was not found, skipping");
    } else {
        const containers = [
            new Uint8Array(mono.stdout),
            new Uint8Array(encodeVorbis(2).stdout)
        ];
        const [one, two] = loadContainers(containers);
        let peak = 0;
        for (const v of one.getAudioData()) peak = Math.max(peak, Math.abs(v));
        check(
            AudioFiles.isCompressed(one.getRawData()),
            "a mono stream stays compressed"
        );
        check(peak > 1, `values beyond full scale are kept (${peak})`);
        check(
            throws(() => two.getAudioData()),
            "a stereo stream can't be decoded"
        );
        // An editor can retune a sample without touching its container
        const warnings = warningsOf(() =>
            loadContainers([containers[0]], { rate: 48_000 })[0].getAudioData()
        );
        check(
            warnings.length === 0,
            "a different rate in the container is ignored"
        );
        // SF3 files don't store the length
        const sf3Bank = (stream: Uint8Array) =>
            load({
                form: "sfbk",
                smpl: stream,
                samples: [{ start: 0, end: stream.length, type: 0x11 }]
            });
        const sf3 = (stream: Uint8Array) => sf3Bank(stream).samples[0];
        const [inSF3] = SoundBankLoader.fromArrayBuffer(
            sf3Bank(containers[0]).writeSF3()
        ).samples;
        check(
            AudioFiles.isCompressed(inSF3.getRawData()) &&
                equals(inSF3.getRawData(), containers[0]),
            "a mono Ogg Vorbis stream stays compressed in SF3"
        );
        const [fromStereo] = SoundBankLoader.fromArrayBuffer(
            sf3Bank(containers[1]).writeSF3()
        ).samples;
        check(
            AudioFiles.isCompressed(fromStereo.getRawData()) &&
                equals(fromStereo.getRawData(), containers[1]),
            "and so does a stereo one, which core can't decode"
        );
        const [inSF2] = SoundBankLoader.fromArrayBuffer(
            sf3Bank(containers[0]).writeSF2()
        ).samples;
        check(
            !AudioFiles.isCompressed(inSF2.getRawData()) &&
                inSF2.sampleLength === 44_100 &&
                inSF2.getAudioData().some((v) => v !== 0),
            `SF2 decodes it to 16-bit (${inSF2.sampleLength})`
        );
        const lost = containers.map(
            (c) => sf3Bank(c).getSF2Losses().silentSamples
        );
        check(
            lost[0] === 0 && lost[1] === 1,
            `only the stereo stream counts as a loss in SF2 (${lost.join(", ")})`
        );
        check(
            sf3(containers[0]).sampleLength === 44_100,
            "an SF3 stream ends at its last granule position"
        );
        // Adds an offset to the positions of all audio pages after the first ones
        const moved = (offset: number, skip = 0) => {
            const stream = containers[0].slice();
            const view = new DataView(stream.buffer);
            for (let page = 0; page < stream.length;) {
                const segments = stream.subarray(
                    page + 27,
                    page + 27 + stream[page + 26]
                );
                const position = view.getUint32(page + 6, true);
                // The header pages stay at 0
                if (position > 0 && skip-- <= 0)
                    view.setUint32(page + 6, position + offset, true);
                page += 27 + segments.length;
                for (const size of segments) page += size;
            }
            return stream;
        };
        for (const [name, stream, length] of [
            ["starts late", moved(1e6), 44_100],
            ["has a gap", moved(5000, 1), undefined],
            ["has a damaged position", moved(0x7f_00_00_00), 44_100],
            ["is cut off", containers[0].subarray(0, -20), undefined]
        ] as const) {
            const sample = sf3(stream);
            const audio = sample.getAudioData();
            check(
                (!length || sample.sampleLength === length) &&
                    sample.sampleLength > 40_000 &&
                    audio.length === sample.sampleLength &&
                    audio.subarray(-500).some((v) => Math.abs(v) > 0.1),
                `an SF3 stream that ${name} plays to its end (${sample.sampleLength})`
            );
        }
        const empty = loadContainers(containers, {}, { sampleData: false });
        check(
            empty[0].sampleLength === one.sampleLength &&
                empty[1].sampleLength === two.sampleLength,
            "loading without sample data gives the same lengths"
        );
    }
}

console.info("Writing:");
{
    // Every chunk of a 32-bit RIFF file, with the ones inside of lists
    const chunks = (file: ArrayBuffer) => {
        const bytes = new Uint8Array(file);
        const view = new DataView(file);
        const found = new Map<string, Uint8Array>();
        const walk = (from: number, to: number) => {
            for (let i = from; i + 8 <= to;) {
                const id = String.fromCodePoint(...bytes.subarray(i, i + 4));
                const size = view.getUint32(i + 4, true);
                if (id === "LIST") {
                    const type = String.fromCodePoint(
                        ...bytes.subarray(i + 8, i + 12)
                    );
                    // The records of xdta have the same names as the ones of pdta
                    if (type !== "xdta") walk(i + 12, i + 8 + size);
                } else found.set(id, bytes.subarray(i + 8, i + 8 + size));
                i += 8 + size + (size % 2);
            }
        };
        walk(12, bytes.length);
        return found;
    };
    const headers = (file: ArrayBuffer) => {
        const shdr = chunks(file).get("shdr")!;
        const view = new DataView(shdr.buffer, shdr.byteOffset);
        return Array.from({ length: shdr.length / 46 - 1 }, (_, i) => ({
            start: view.getUint32(i * 46 + 20, true),
            end: view.getUint32(i * 46 + 24, true),
            loopStart: view.getUint32(i * 46 + 28, true),
            loopEnd: view.getUint32(i * 46 + 32, true),
            rate: view.getUint32(i * 46 + 36, true),
            type: view.getUint16(i * 46 + 44, true)
        }));
    };
    const formType = (file: ArrayBuffer) =>
        String.fromCodePoint(...new Uint8Array(file, 8, 4));

    const { smpl, headers: addresses } = packContainers([
        buildWAV(1, 8, new Uint8Array([128, 255, 0])),
        wav16,
        buildWAV(1, 24, new Uint8Array([1, 0, 0, 255, 255, 255])),
        buildWAV(3, 32, f32(1.5, -2))
    ]);
    const bank = load({
        smpl,
        samples: addresses.map((h) => ({ ...h, loopStart: 1, loopEnd: 70 }))
    });
    const sfe = bank.writeSFe();
    const read = SoundBankLoader.fromArrayBuffer(sfe);
    check(formType(sfe) === "SFe4", "the form type is SFe4");
    check(
        read.samples.every(
            (s, i) =>
                formatOf(s) === formatOf(bank.samples[i]) &&
                equals(s.getAudioData(), bank.samples[i].getAudioData()) &&
                s.loopStart === 1 &&
                s.loopEnd === 70
        ),
        "every format comes back with the same points and loops, also after an odd length"
    );
    check(
        headers(sfe).every(
            (h) => h.start % 2 === 0 && (h.type & 0x80_10) === 0
        ),
        "containers start at even offsets, and the sample type has no flags"
    );
    check(
        headers(sfe).every(({ start, end }, i) =>
            equals(
                chunks(sfe).get("smpl")!.subarray(start, end),
                bank.samples[i].getRawData() ?? []
            )
        ),
        "WAV files are written back unchanged"
    );
    check(
        BasicSoundBank.copyFrom(bank).samples.every(
            (s, i) => s.getRawData() === bank.samples[i].getRawData()
        ),
        "copied samples keep their data"
    );
    const edited = load({ smpl: wav16, samples: [{ start: 0, end: 52 }] });
    const points = new Float32Array([0.6 / 32_768, -0.6 / 32_768, 2, -2]);
    edited.samples[0].setAudioData(points, 44_100);
    const [floats] = SoundBankLoader.fromArrayBuffer(edited.writeSFe()).samples;
    check(
        formatOf(floats) === "f32le" && equals(floats.getAudioData(), points),
        "new audio is saved as floats"
    );
    check(
        equals(
            SoundBankLoader.fromArrayBuffer(
                edited.writeSF2()
            ).samples[0].getAudioData(),
            [1 / 32_768, -1 / 32_768, 32_767 / 32_768, -1]
        ),
        "SF2 gets 16-bit points, rounded and limited"
    );
    const wav24 = new Uint8Array(
        AudioFiles.writeWAV([points], 44_100, {
            format: "s24le",
            normalizeAudio: false
        })
    );
    edited.samples[0].setRawData(wav24, points.length);
    check(
        equals(
            SoundBankLoader.fromArrayBuffer(
                edited.writeSFe()
            ).samples[0].getRawData(),
            wav24
        ),
        "a WAV file from AudioFiles.writeWAV keeps its format"
    );

    check(
        bank.getSF2Losses().sampleFormats === 2,
        "24-bit and float samples count as losses in SF2"
    );

    const sf2 = bank.writeSF2();
    const sf2Headers = headers(sf2);
    const sf2Smpl = chunks(sf2).get("smpl")!;
    check(
        sf2Headers.every(
            (h, i) =>
                h.loopStart === h.start + 1 &&
                h.loopEnd === h.start + 70 &&
                sf2Smpl
                    .subarray(
                        h.end * 2,
                        (sf2Headers[i + 1]?.start ?? h.end + 46) * 2
                    )
                    .every((b) => b === 0) &&
                (sf2Headers[i + 1]?.start ?? h.end + 46) - h.end >= 46
        ),
        "SF2 gets 46 zero points after each sample, and the loops past the end are kept"
    );
    check(
        equals(SoundBankLoader.fromArrayBuffer(sf2).samples[3].getAudioData(), [
            32_767 / 32_768,
            -1
        ]),
        "a float sample is limited to 16 bits in SF2"
    );

    // PCM samples come first in SF3 files, as FluidSynth's SoundFont 3 format asks
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3]);
    const mixed = packContainers([flac, wav16, flac, wav16]);
    const sf3 = load({ smpl: mixed.smpl, samples: mixed.headers }).writeSF3();
    const [flac1, pcm1, flac2, pcm2] = headers(sf3);
    const sf3Samples = SoundBankLoader.fromArrayBuffer(sf3).samples;
    check(
        // PCM samples count in points and compressed ones in bytes
        Math.max(pcm1.end, pcm2.end) * 2 <=
            Math.min(flac1.start, flac2.start) &&
            [flac1, flac2].every((h) => (h.type & 0x10) > 0) &&
            [pcm1, pcm2].every((h) => (h.type & 0x10) === 0) &&
            sf3Samples.every((s, i) =>
                i % 2 === 0
                    ? equals(s.getRawData(), flac)
                    : equals(s.getAudioData(), wav16Points)
            ),
        "SF3 puts the PCM samples first and keeps the order of the bank"
    );

    // ROM information only exists in SF2
    bank.soundBankInfo.romInfo = "ROM";
    bank.soundBankInfo.romVersion = { major: 1, minor: 2 };
    const inSFe = chunks(bank.writeSFe());
    const inSF2 = chunks(bank.writeSF2());
    check(
        ["irom", "iver", "sm24"].every((id) => !inSFe.has(id)) &&
            inSF2.has("irom") &&
            inSF2.has("iver"),
        "the ROM chunks are only written to SF2"
    );

    // A bank over 4 GB, without using that much memory
    const huge = load({
        smpl: wav16,
        samples: Array.from({ length: 5 }, () => ({ start: 0, end: 52 }))
    });
    const gigabyte = new Int16Array(1 << 29);
    for (const s of huge.samples) s.setRawData(gigabyte);
    check(
        errorOf(() => huge.writeSFe()).includes("rf64") &&
            errorOf(() => huge.writeSF2()).includes("4 GB") &&
            errorOf(() => huge.writeDLS()).includes("4 GB"),
        "a file over 4 GB is refused without 64-bit chunk sizes"
    );
}

finish("sfe_container_test");
