// SoundFont 2 samples: stereo links, points past the smpl chunk, and far loop points when writing (SFe 4.0, section 9)
import { expect, test } from "vitest";
import {
    BasicSample,
    BasicSoundBank,
    SampleTypes,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import { buildTestFile } from "./sfe_file_builder";

SpessaLog.setLogLevel(false, false, false);

// Stereo links: a pair only forms when both samples link each other
const MONO = SampleTypes.monoSample;
const RIGHT = SampleTypes.rightSample;
const LEFT = SampleTypes.leftSample;
// Each sample has 100 points, followed by the 46 zero points of SoundFont 2
const POINTS = 146;

function load(links: { type: number; link: number }[]) {
    const smpl = new Uint8Array(links.length * POINTS * 2);
    return SoundBankLoader.fromArrayBuffer(
        buildTestFile({
            form: "sfbk",
            smpl,
            samples: links.map(({ type, link }, i) => ({
                start: i * POINTS,
                end: i * POINTS + 100,
                type,
                link
            }))
        })
    );
}

test("two samples that link each other form a pair", () => {
    const bank = load([
        { type: LEFT, link: 1 },
        { type: RIGHT, link: 0 }
    ]);
    expect(bank.samples[0].linkedSample).toBe(bank.samples[1]);
    expect(bank.samples[1].linkedSample).toBe(bank.samples[0]);
});

// A file like this comes from a writer that stored the wrong index for one sample
test("the first sample links to the second, but the second pairs with the third", () => {
    const bank = load([
        { type: LEFT, link: 1 },
        { type: RIGHT, link: 2 },
        { type: LEFT, link: 1 }
    ]);
    // The second and the third sample form the pair
    expect(bank.samples[1].linkedSample).toBe(bank.samples[2]);
    expect(bank.samples[2].linkedSample).toBe(bank.samples[1]);
    // The first sample becomes mono
    expect(bank.samples[0].linkedSample).toBeUndefined();
    expect(bank.samples[0].sampleType).toBe(MONO);
});

test("points past the end of the smpl chunk are 0, and the sample keeps its length (sections 9.2 and 9.3)", () => {
    const smpl = new Uint8Array(100);
    for (let i = 0; i < smpl.length; i += 2) smpl[i + 1] = 0x40;
    const bank = SoundBankLoader.fromArrayBuffer(
        buildTestFile({
            form: "sfbk",
            smpl,
            samples: [{ start: 0, end: 100 }]
        })
    );
    const audio = bank.samples[0].getAudioData();
    expect(audio).toHaveLength(100);
    expect(audio.subarray(0, 50).every((v) => v === 0.5)).toBe(true);
    expect(audio.subarray(50).every((v) => v === 0)).toBe(true);
});

/**
 * A sample with 100 points whose loop starts at point 10.
 */
function sample(name: string, loopEnd: number) {
    const s = new BasicSample(
        name,
        44_100,
        60,
        0,
        SampleTypes.monoSample,
        10,
        loopEnd
    );
    const data = new Float32Array(100);
    for (let i = 0; i < data.length; i++) data[i] = Math.sin(i / 5) * 0.5;
    s.setAudioData(data, 44_100);
    return s;
}

/**
 * Finds a chunk of the written file by its name and gives its data.
 */
function findChunk(file: Uint8Array, id: string) {
    const name = [...id].map((c) => c.charCodeAt(0));
    for (let i = 0; i + 8 <= file.length; i++) {
        if (name.every((b, j) => file[i + j] === b)) {
            const size = new DataView(file.buffer, file.byteOffset).getUint32(
                i + 4,
                true
            );
            return file.subarray(i + 8, i + 8 + size);
        }
    }
    throw new Error(`No ${id} chunk.`);
}

test("a loop point past the end of smpl is written as it is, without zero points to reach it", () => {
    const bank = new BasicSoundBank();
    // The first loop ends far past the end of all the sample data, the second one fits
    bank.addSamples([sample("far", 5000), sample("near", 90)]);
    const file = new Uint8Array(bank.writeSF2());
    const smplPoints = findChunk(file, "smpl").length / 2;
    expect(
        smplPoints,
        "smpl holds only the samples and their 46 zero points"
    ).toBe(2 * (100 + 46));
    const shdr = new DataView(findChunk(file, "shdr").slice().buffer);
    for (let i = 0; i < 2; i++) {
        const offset = i * 46;
        const start = shdr.getUint32(offset + 20, true);
        const loopStart = shdr.getUint32(offset + 28, true);
        const loopEnd = shdr.getUint32(offset + 32, true);
        expect(
            [loopStart - start, loopEnd - start],
            `the loop points of sample ${i} keep their distance from its start`
        ).toEqual([10, i === 0 ? 5000 : 90]);
    }

    // The zero points don't change the samples
    const read = SoundBankLoader.fromArrayBuffer(file.buffer);
    expect(
        read.samples[0],
        "the loop past the end of smpl reads back the same"
    ).toMatchObject({ loopStart: 10, loopEnd: 5000 });
    for (const [i, s] of read.samples.entries()) {
        const original = bank.samples[i].getAudioData();
        const audio = s.getAudioData();
        const text = `sample ${i} reads back the same`;
        expect(audio, text).toHaveLength(100);
        expect(
            audio.every((v, j) => Math.abs(v - original[j]) < 1e-4),
            text
        ).toBe(true);
    }
});
