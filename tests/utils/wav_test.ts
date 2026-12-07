/**
 * Tests AudioFiles.readWAV and AudioFiles.writeWAV: every format, reading back written files, loops, metadata
 * and damaged files.
 */
import { AudioFiles, audioToWav, type WaveFormat, wavToAudio } from "../../src";
import { buildWAV, joinBytes } from "../soundbank/sfe_file_builder";
import { check, finish } from "../synth/sfe/sfe_test_utils";

const equals = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

const errorOf = (run: () => unknown) => {
    try {
        run();
        return "";
    } catch (error) {
        return String(error);
    }
};

// Reads the file and writes it again with everything that was read
const rewrite = (file: ArrayBuffer | Uint8Array) => {
    const wav = AudioFiles.readWAV(file);
    return new Uint8Array(
        AudioFiles.writeWAV(wav.audioData, wav.sampleRate, {
            ...wav,
            normalizeAudio: false
        })
    );
};

const bytesOf = (data: ArrayBufferView) =>
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

const u8Data = new Uint8Array(256).map((_, i) => i);
const s16Data = bytesOf(new Int16Array(65_536).map((_, i) => i - 32_768));
// 100,000 values from the whole range
const s24Data = new Uint8Array(300_000);
for (let i = 0; i < 100_000; i++) {
    const value = Math.floor(i * 167.772_16) - 8_388_608;
    s24Data.set(
        [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff],
        i * 3
    );
}
const f32Data = bytesOf(
    new Float32Array(10_000).map((_, i) => Math.sin(i) * 10 ** ((i % 60) - 30))
);

console.info("Reading and writing every format:");
for (const [format, tag, bits, data] of [
    ["u8", 1, 8, u8Data],
    ["s16le", 1, 16, s16Data],
    ["s24le", 1, 24, s24Data],
    ["f32le", 3, 32, f32Data]
] satisfies [WaveFormat, number, number, Uint8Array][]) {
    for (const channels of [1, 2]) {
        const wav = AudioFiles.readWAV(buildWAV(tag, bits, data, { channels }));
        const again = AudioFiles.readWAV(
            rewrite(buildWAV(tag, bits, data, { channels }))
        );
        check(
            wav.format === format &&
                again.format === format &&
                wav.audioData.length === channels &&
                wav.audioData[0].length ===
                    data.length / (bits / 8) / channels &&
                wav.audioData.every((c, i) => equals(c, again.audioData[i])),
            `${format} with ${channels} channel(s) does not change`
        );
    }
    const file = AudioFiles.writeWAV([new Float32Array(3)], 44_100, { format });
    check(
        AudioFiles.readWAV(file).format === format &&
            equals(rewrite(file), new Uint8Array(file)),
        `a written ${format} file comes out the same`
    );
}
{
    const values = new Float32Array([
        1.5,
        -2,
        Number.NaN,
        Number.POSITIVE_INFINITY
    ]);
    const [audio] = AudioFiles.readWAV(
        buildWAV(3, 32, bytesOf(values))
    ).audioData;
    check(
        equals(audio, [1.5, -2, 0, 0]),
        "floats over 1 are kept, NaN and infinity become 0"
    );
}

console.info("Formats that are only read:");
{
    const alaw = AudioFiles.readWAV(
        buildWAV(6, 8, new Uint8Array([0x2a, 0xaa, 0x55, 0xd5, 0x80]))
    );
    // The values of the G.711 table, as 16-bit integers
    check(
        alaw.format === "alaw" &&
            equals(
                alaw.audioData[0].map((v) => v * 32_768),
                [-32_256, 32_256, -8, 8, 5504]
            ),
        `A-law (${alaw.audioData[0].map((v) => v * 32_768).join(", ")})`
    );
    check(
        AudioFiles.readWAV(rewrite(buildWAV(6, 8, u8Data))).format ===
            "s16le" &&
            equals(
                AudioFiles.readWAV(rewrite(buildWAV(6, 8, u8Data)))
                    .audioData[0],
                AudioFiles.readWAV(buildWAV(6, 8, u8Data)).audioData[0]
            ),
        "A-law is written as 16-bit without a change"
    );
    const s32 = AudioFiles.readWAV(
        buildWAV(1, 32, bytesOf(new Int32Array([2 ** 30, -(2 ** 31)])))
    );
    check(
        s32.format === "s32le" && equals(s32.audioData[0], [0.5, -1]),
        "32-bit integers"
    );
    const f64 = AudioFiles.readWAV(
        buildWAV(3, 64, bytesOf(new Float64Array([0.25, 1e300, -1])))
    );
    check(
        f64.format === "f64le" && equals(f64.audioData[0], [0.25, 0, -1]),
        "64-bit floats, and one that doesn't fit 32 bits becomes 0"
    );
    check(
        AudioFiles.readWAV(rewrite(buildWAV(1, 32, new Uint8Array(8))))
            .format === "f32le" &&
            AudioFiles.readWAV(rewrite(buildWAV(3, 64, new Uint8Array(8))))
                .format === "f32le",
        "both are written as 32-bit floats"
    );
    check(
        AudioFiles.readWAV(buildWAV(3, 32, f32Data, { extensible: true }))
            .format === "f32le",
        "WAVE_FORMAT_EXTENSIBLE"
    );
    check(
        errorOf(() =>
            AudioFiles.readWAV(buildWAV(2, 4, new Uint8Array(4)))
        ).includes("Unsupported"),
        "ADPCM is refused"
    );
}

console.info("Normalizing:");
for (const [format, loudest] of [
    ["u8", 127 / 128],
    ["s16le", 32_767 / 32_768],
    ["s24le", 8_388_607 / 8_388_608],
    ["f32le", 1]
] as const) {
    const [audio] = AudioFiles.readWAV(
        AudioFiles.writeWAV([new Float32Array([0.1, -0.05])], 44_100, {
            format
        })
    ).audioData;
    check(audio[0] === loudest, `the loudest ${format} value is ${audio[0]}`);
}
{
    const [audio] = AudioFiles.readWAV(
        AudioFiles.writeWAV([new Float32Array([2, -2, 0.5])], 44_100, {
            normalizeAudio: false
        })
    ).audioData;
    check(
        equals(audio, [32_767 / 32_768, -1, 0.5]),
        "without it, values that are too loud are limited"
    );
}

console.info("Loops and metadata:");
{
    const audio = [new Float32Array(1000), new Float32Array(1000)];
    const metadata = { title: "Žluťoučký", artist: "日本", genre: "Test" };
    const file = AudioFiles.writeWAV(audio, 44_100, {
        loopStart: 100,
        loopEnd: 900,
        metadata
    });
    const wav = AudioFiles.readWAV(file);
    check(
        wav.loopStart === 100 && wav.loopEnd === 900,
        `the loop (${wav.loopStart} to ${wav.loopEnd})`
    );
    check(
        JSON.stringify(wav.metadata) ===
            JSON.stringify({
                artist: "日本",
                genre: "Test",
                title: "Žluťoučký"
            }),
        `the metadata (${JSON.stringify(wav.metadata)})`
    );
    check(
        equals(rewrite(file), new Uint8Array(file)),
        "the whole file is the same when written again"
    );
    const empty = AudioFiles.writeWAV(audio, 44_100, {
        metadata: { title: undefined }
    });
    check(
        equals(
            new Uint8Array(empty),
            new Uint8Array(AudioFiles.writeWAV(audio, 44_100))
        ) && equals(rewrite(empty), new Uint8Array(empty)),
        "metadata without any text is left out"
    );

    // The end point of a smpl loop is played too
    const smpl = new Uint8Array(8 + 60);
    const view = new DataView(smpl.buffer);
    smpl.set([0x73, 0x6d, 0x70, 0x6c, 60]);
    view.setUint32(8 + 28, 1, true);
    view.setUint32(8 + 36 + 8, 100, true);
    view.setUint32(8 + 36 + 12, 899, true);
    const withSmpl = AudioFiles.readWAV(
        joinBytes(new Uint8Array(AudioFiles.writeWAV(audio, 44_100)), smpl)
    );
    check(
        withSmpl.loopStart === 100 && withSmpl.loopEnd === 900,
        "the loop of a smpl chunk"
    );
    const afterZeros = AudioFiles.readWAV(
        joinBytes(
            new Uint8Array(AudioFiles.writeWAV(audio, 44_100)),
            new Uint8Array(16),
            smpl
        )
    );
    check(
        afterZeros.loopStart === 100 && afterZeros.loopEnd === 900,
        "also after a run of zeros"
    );
}

console.info("Unusual files:");
{
    const file = buildWAV(1, 16, s16Data);
    const [audio] = AudioFiles.readWAV(file).audioData;
    for (const offset of [1, 2, 3]) {
        const shifted = joinBytes(new Uint8Array(offset), file).subarray(
            offset
        );
        check(
            equals(AudioFiles.readWAV(shifted).audioData[0], audio),
            `a file that starts at byte ${offset} of its buffer`
        );
    }
    check(
        equals(AudioFiles.readWAV(Buffer.from(file)).audioData[0], audio) &&
            equals(
                AudioFiles.readWAV(
                    Buffer.concat([Buffer.from([1]), file]).subarray(1)
                ).audioData[0],
                audio
            ),
        "Node buffers"
    );
    check(
        AudioFiles.readWAV(file.subarray(0, -101)).audioData[0].length ===
            65_536 - 51 &&
            AudioFiles.readWAV(
                buildWAV(1, 16, s16Data, { dataSize: 0xff_ff_ff_ff })
            ).audioData[0].length === 65_536,
        "a data chunk that is cut off"
    );
    const noPad = joinBytes(
        buildWAV(1, 8, new Uint8Array(3)),
        new Uint8Array(
            AudioFiles.writeWAV([new Float32Array(8)], 8000)
        ).subarray(12)
    );
    const loop = new Uint8Array(
        AudioFiles.writeWAV([new Float32Array(8)], 8000, {
            loopStart: 1,
            loopEnd: 2
        })
    ).subarray(60);
    check(
        AudioFiles.readWAV(joinBytes(buildWAV(1, 8, new Uint8Array(3)), loop))
            .loopStart === 1,
        "a missing pad byte"
    );
    for (const format of ["s16le", "f32le"] as const) {
        const channels = [new Float32Array(3), new Float32Array(4).fill(1)];
        check(
            AudioFiles.readWAV(
                AudioFiles.writeWAV(channels, 44_100, { format })
            ).audioData[1].length === 3,
            `a second channel that is too long is cut (${format})`
        );
    }
    const notFinite = AudioFiles.readWAV(
        AudioFiles.writeWAV(
            [new Float32Array([Number.NaN, Infinity, 0.5])],
            8000,
            {
                format: "f32le",
                normalizeAudio: false
            }
        )
    ).audioData[0];
    check(
        notFinite[0] === 0 && notFinite[1] === 0 && notFinite[2] === 0.5,
        "NaN and infinity become silence in 32-bit floats too"
    );
    const short = AudioFiles.writeWAV(
        [new Float32Array(4), new Float32Array(2)],
        8000,
        {
            format: "u8",
            normalizeAudio: false
        }
    );
    check(
        AudioFiles.readWAV(short).audioData[1].every((v) => v === 0),
        "a second channel that is too short ends in silence"
    );
    check(
        AudioFiles.readWAV(
            buildWAV(1, 16, new Uint8Array(8), { before: new Uint8Array(16) })
        ).audioData[0].length === 4,
        "zeros between the chunks"
    );
    const lengthOf = (file: Uint8Array) => {
        try {
            return AudioFiles.readWAV(file).audioData[0].length;
        } catch {
            return -1;
        }
    };
    check(
        [1, 2, 3, 4, 5, 6, 7, 9, 12].every(
            (zeros) =>
                lengthOf(
                    buildWAV(1, 16, new Uint8Array(8), {
                        before: new Uint8Array(zeros)
                    })
                ) === 4
        ),
        "a run of zeros that isn't a multiple of 8 bytes long"
    );
    // A chunk whose name is all zeros but whose size is real is skipped by its size
    check(
        lengthOf(
            buildWAV(1, 16, new Uint8Array(8), {
                before: new Uint8Array([
                    0, 0, 0, 0, 4, 0, 0, 0, 97, 98, 99, 100
                ])
            })
        ) === 4,
        "a chunk with a name of zeros and a size"
    );
    const junk = new Uint8Array([0x6a, 0x75, 0x6e, 0x6b, 3, 0, 0, 0, 1, 2, 3]);
    check(
        [254, 256, 512].every(
            (size) =>
                AudioFiles.readWAV(
                    buildWAV(1, 16, new Uint8Array(size), { before: junk })
                ).audioData[0].length ===
                size / 2
        ),
        "a missing pad byte before the data, whose size looks like text"
    );
    // The low byte of the size is "a", so "ataa" one byte later looks like a chunk name too
    check(
        lengthOf(
            buildWAV(1, 8, new Uint8Array(0x61).fill(0x80), { before: junk })
        ) === 0x61,
        "a missing pad byte before a chunk whose name and size look like a name one byte later"
    );
    check(
        AudioFiles.readWAV(noPad).audioData[0].length === 3 &&
            AudioFiles.readWAV(noPad).format === "u8",
        "the first fmt and data chunks count"
    );
    check(
        errorOf(() => AudioFiles.readWAV(new Uint8Array(4))) !== "" &&
            errorOf(() => AudioFiles.readWAV(file.subarray(0, 36))) !== "",
        "files without audio are refused"
    );
}

console.info("The old names:");
{
    const audio = [new Float32Array([0.5, -0.25, 1])];
    const options = { format: "s24le", loopStart: 1, loopEnd: 2 } as const;
    // They stay until 4.5.0
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const old = audioToWav(audio, 8000, options);
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const read = wavToAudio(old);
    check(
        equals(
            new Uint8Array(old),
            new Uint8Array(AudioFiles.writeWAV(audio, 8000, options))
        ) && JSON.stringify(read) === JSON.stringify(AudioFiles.readWAV(old)),
        "audioToWav and wavToAudio work like AudioFiles.writeWAV and AudioFiles.readWAV"
    );
}

finish("wav_test");
