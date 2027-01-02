/**
 * Tests AudioFiles.readWAV and AudioFiles.writeWAV: every format, reading back written files, loops, metadata
 * and damaged files.
 */
import { describe, expect, test } from "vitest";
import { AudioFiles, type WaveFormat } from "../../src";
import { buildWAV, joinBytes } from "../soundbank/sfe_file_builder";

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
    const value = Math.floor(i * 167.77216) - 8_388_608;
    s24Data.set(
        [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff],
        i * 3
    );
}
const f32Data = bytesOf(
    new Float32Array(10_000).map((_, i) => Math.sin(i) * 10 ** ((i % 60) - 30))
);

describe("reading and writing every format", () => {
    for (const [format, tag, bits, data] of [
        ["u8", 1, 8, u8Data],
        ["s16le", 1, 16, s16Data],
        ["s24le", 1, 24, s24Data],
        ["f32le", 3, 32, f32Data]
    ] satisfies [WaveFormat, number, number, Uint8Array][]) {
        for (const channels of [1, 2]) {
            test(`${format} with ${channels} channel(s) does not change`, () => {
                const file = buildWAV(tag, bits, data, { channels });
                const wav = AudioFiles.readWAV(file);
                const again = AudioFiles.readWAV(rewrite(file));
                expect(wav.format).toBe(format);
                expect(again.format).toBe(format);
                expect(wav.audioData).toHaveLength(channels);
                expect(wav.audioData[0]).toHaveLength(
                    data.length / (bits / 8) / channels
                );
                expect(again.audioData).toEqual(wav.audioData);
            });
        }

        test(`a written ${format} file comes out the same`, () => {
            const file = AudioFiles.writeWAV([new Float32Array(3)], 44_100, {
                format
            });
            expect(AudioFiles.readWAV(file).format).toBe(format);
            expect(rewrite(file)).toEqual(new Uint8Array(file));
        });
    }

    test("floats over 1 are kept, NaN and infinity become 0", () => {
        const values = new Float32Array([1.5, -2, NaN, Infinity]);
        const [audio] = AudioFiles.readWAV(
            buildWAV(3, 32, bytesOf(values))
        ).audioData;
        expect([...audio]).toEqual([1.5, -2, 0, 0]);
    });
});

describe("formats that are only read", () => {
    test("A-law", () => {
        const alaw = AudioFiles.readWAV(
            buildWAV(6, 8, new Uint8Array([0x2a, 0xaa, 0x55, 0xd5, 0x80]))
        );
        expect(alaw.format).toBe("alaw");
        // The values of the G.711 table, as 16-bit integers
        expect([...alaw.audioData[0].map((v) => v * 32_768)]).toEqual([
            -32_256, 32_256, -8, 8, 5504
        ]);
    });

    test("A-law is written as 16-bit without a change", () => {
        const file = buildWAV(6, 8, u8Data);
        const again = AudioFiles.readWAV(rewrite(file));
        expect(again.format).toBe("s16le");
        expect(again.audioData).toEqual(AudioFiles.readWAV(file).audioData);
    });

    test("32-bit integers", () => {
        const s32 = AudioFiles.readWAV(
            buildWAV(1, 32, bytesOf(new Int32Array([2 ** 30, -(2 ** 31)])))
        );
        expect(s32.format).toBe("s32le");
        expect([...s32.audioData[0]]).toEqual([0.5, -1]);
    });

    test("64-bit floats, and one that doesn't fit 32 bits becomes 0", () => {
        const f64 = AudioFiles.readWAV(
            buildWAV(3, 64, bytesOf(new Float64Array([0.25, 1e300, -1])))
        );
        expect(f64.format).toBe("f64le");
        expect([...f64.audioData[0]]).toEqual([0.25, 0, -1]);
    });

    test("32-bit integers and 64-bit floats are written as 32-bit floats", () => {
        for (const file of [
            buildWAV(1, 32, new Uint8Array(8)),
            buildWAV(3, 64, new Uint8Array(8))
        ])
            expect(AudioFiles.readWAV(rewrite(file)).format).toBe("f32le");
    });

    test("WAVE_FORMAT_EXTENSIBLE", () => {
        expect(
            AudioFiles.readWAV(buildWAV(3, 32, f32Data, { extensible: true }))
                .format
        ).toBe("f32le");
    });

    test("ADPCM is refused", () => {
        expect(() =>
            AudioFiles.readWAV(buildWAV(2, 4, new Uint8Array(4)))
        ).toThrow("Unsupported");
    });
});

describe("normalizing", () => {
    for (const [format, loudest] of [
        ["u8", 127 / 128],
        ["s16le", 32_767 / 32_768],
        ["s24le", 8_388_607 / 8_388_608],
        ["f32le", 1]
    ] as const) {
        test(`the loudest ${format} value is ${loudest}`, () => {
            const [audio] = AudioFiles.readWAV(
                AudioFiles.writeWAV([new Float32Array([0.1, -0.05])], 44_100, {
                    format
                })
            ).audioData;
            expect(audio[0]).toBe(loudest);
        });
    }

    test("without it, values that are too loud are limited", () => {
        const [audio] = AudioFiles.readWAV(
            AudioFiles.writeWAV([new Float32Array([2, -2, 0.5])], 44_100, {
                normalizeAudio: false
            })
        ).audioData;
        expect([...audio]).toEqual([32_767 / 32_768, -1, 0.5]);
    });
});

describe("loops and metadata", () => {
    const audio = [new Float32Array(1000), new Float32Array(1000)];

    test("they are read back, and the whole file is the same when written again", () => {
        const metadata = { title: "Žluťoučký", artist: "日本", genre: "Test" };
        const file = AudioFiles.writeWAV(audio, 44_100, {
            loopStart: 100,
            loopEnd: 900,
            metadata
        });
        const wav = AudioFiles.readWAV(file);
        expect(wav).toMatchObject({ loopStart: 100, loopEnd: 900 });
        expect(wav.metadata).toEqual(metadata);
        expect(rewrite(file)).toEqual(new Uint8Array(file));
    });

    test("metadata without any text is left out", () => {
        const file = AudioFiles.writeWAV(audio, 44_100, {
            metadata: { title: undefined }
        });
        expect(new Uint8Array(file)).toEqual(
            new Uint8Array(AudioFiles.writeWAV(audio, 44_100))
        );
        expect(rewrite(file)).toEqual(new Uint8Array(file));
    });

    test("the loop of a smpl chunk is read, also after a run of zeros", () => {
        // The end point of a smpl loop is played too
        const smpl = new Uint8Array(8 + 60);
        const view = new DataView(smpl.buffer);
        smpl.set([0x73, 0x6d, 0x70, 0x6c, 60]);
        view.setUint32(8 + 28, 1, true);
        view.setUint32(8 + 36 + 8, 100, true);
        view.setUint32(8 + 36 + 12, 899, true);
        const file = new Uint8Array(AudioFiles.writeWAV(audio, 44_100));
        for (const zeros of [0, 16])
            expect(
                AudioFiles.readWAV(
                    joinBytes(file, new Uint8Array(zeros), smpl)
                ),
                `${zeros} zeros`
            ).toMatchObject({ loopStart: 100, loopEnd: 900 });
    });
});

describe("unusual files", () => {
    const file = buildWAV(1, 16, s16Data);
    const [audio] = AudioFiles.readWAV(file).audioData;
    for (const offset of [1, 2, 3]) {
        test(`a file that starts at byte ${offset} of its buffer`, () => {
            const shifted = joinBytes(new Uint8Array(offset), file).subarray(
                offset
            );
            expect(AudioFiles.readWAV(shifted).audioData[0]).toEqual(audio);
        });
    }

    test("Node buffers", () => {
        expect(AudioFiles.readWAV(Buffer.from(file)).audioData[0]).toEqual(
            audio
        );
        expect(
            AudioFiles.readWAV(
                Buffer.concat([Buffer.from([1]), file]).subarray(1)
            ).audioData[0]
        ).toEqual(audio);
    });

    test("a data chunk that is cut off", () => {
        expect(
            AudioFiles.readWAV(file.subarray(0, -101)).audioData[0]
        ).toHaveLength(65_536 - 51);
        expect(
            AudioFiles.readWAV(
                buildWAV(1, 16, s16Data, { dataSize: 0xff_ff_ff_ff })
            ).audioData[0]
        ).toHaveLength(65_536);
    });

    test("a missing pad byte", () => {
        const loop = new Uint8Array(
            AudioFiles.writeWAV([new Float32Array(8)], 8000, {
                loopStart: 1,
                loopEnd: 2
            })
        ).subarray(60);
        expect(
            AudioFiles.readWAV(
                joinBytes(buildWAV(1, 8, new Uint8Array(3)), loop)
            ).loopStart
        ).toBe(1);
    });

    test("a second channel that is too long is cut", () => {
        const channels = [new Float32Array(3), new Float32Array(4).fill(1)];
        for (const format of ["s16le", "f32le"] as const) {
            const { audioData } = AudioFiles.readWAV(
                AudioFiles.writeWAV(channels, 44_100, { format })
            );
            expect(audioData[1], format).toHaveLength(3);
        }
    });

    test("NaN and infinity become silence in 32-bit floats too", () => {
        const [notFinite] = AudioFiles.readWAV(
            AudioFiles.writeWAV(
                [new Float32Array([NaN, Infinity, 0.5])],
                8000,
                {
                    format: "f32le",
                    normalizeAudio: false
                }
            )
        ).audioData;
        expect([...notFinite]).toEqual([0, 0, 0.5]);
    });

    test("a second channel that is too short ends in silence", () => {
        const short = AudioFiles.writeWAV(
            [new Float32Array(4), new Float32Array(2)],
            8000,
            {
                format: "u8",
                normalizeAudio: false
            }
        );
        expect([...AudioFiles.readWAV(short).audioData[1]]).toEqual([
            0, 0, 0, 0
        ]);
    });

    test("zeros between the chunks", () => {
        expect(
            AudioFiles.readWAV(
                buildWAV(1, 16, new Uint8Array(8), {
                    before: new Uint8Array(16)
                })
            ).audioData[0]
        ).toHaveLength(4);
    });

    const lengthOf = (file: Uint8Array) =>
        AudioFiles.readWAV(file).audioData[0].length;

    test("a run of zeros that isn't a multiple of 8 bytes long", () => {
        for (const zeros of [1, 2, 3, 4, 5, 6, 7, 9, 12]) {
            const file = buildWAV(1, 16, new Uint8Array(8), {
                before: new Uint8Array(zeros)
            });
            expect(lengthOf(file), `${zeros} zeros`).toBe(4);
        }
    });

    test("a chunk whose name is all zeros but whose size is real is skipped by its size", () => {
        expect(
            lengthOf(
                buildWAV(1, 16, new Uint8Array(8), {
                    before: new Uint8Array([
                        0, 0, 0, 0, 4, 0, 0, 0, 97, 98, 99, 100
                    ])
                })
            )
        ).toBe(4);
    });

    const junk = new Uint8Array([0x6a, 0x75, 0x6e, 0x6b, 3, 0, 0, 0, 1, 2, 3]);

    test("a missing pad byte before the data, whose size looks like text", () => {
        for (const size of [254, 256, 512])
            expect(
                lengthOf(
                    buildWAV(1, 16, new Uint8Array(size), { before: junk })
                ),
                `${size} bytes`
            ).toBe(size / 2);
    });

    // The low byte of the size is "a", so "ataa" one byte later looks like a chunk name too
    test("a missing pad byte before the data, whose size makes a second chunk name", () => {
        expect(
            lengthOf(
                buildWAV(1, 8, new Uint8Array(0x61).fill(0x80), {
                    before: junk
                })
            )
        ).toBe(0x61);
    });

    test("the first fmt and data chunks count", () => {
        const wav = AudioFiles.readWAV(
            joinBytes(
                buildWAV(1, 8, new Uint8Array(3)),
                new Uint8Array(
                    AudioFiles.writeWAV([new Float32Array(8)], 8000)
                ).subarray(12)
            )
        );
        expect(wav.audioData[0]).toHaveLength(3);
        expect(wav.format).toBe("u8");
    });

    test("files without audio are refused", () => {
        expect(() => AudioFiles.readWAV(new Uint8Array(4))).toThrow();
        expect(() => AudioFiles.readWAV(file.subarray(0, 36))).toThrow();
    });
});
