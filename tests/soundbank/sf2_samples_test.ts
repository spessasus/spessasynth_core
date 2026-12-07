// SoundFont 2 samples: stereo links, points past the smpl chunk, and far loop points when writing (SFe 4.0, section 9)
import {
    BasicSample,
    BasicSoundBank,
    SampleTypes,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import { check, finish } from "../synth/sfe/sfe_test_utils";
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

{
    const bank = load([
        { type: LEFT, link: 1 },
        { type: RIGHT, link: 0 }
    ]);
    check(
        bank.samples[0].linkedSample === bank.samples[1] &&
            bank.samples[1].linkedSample === bank.samples[0],
        "two samples that link each other form a pair"
    );
}

// The first sample links to the second, but the second pairs with the third.
// A file like this comes from a writer that stored the wrong index for one sample
{
    const bank = load([
        { type: LEFT, link: 1 },
        { type: RIGHT, link: 2 },
        { type: LEFT, link: 1 }
    ]);
    check(
        bank.samples[1].linkedSample === bank.samples[2] &&
            bank.samples[2].linkedSample === bank.samples[1],
        "the second and the third sample form the pair"
    );
    check(
        bank.samples[0].linkedSample === undefined &&
            bank.samples[0].sampleType === MONO,
        "the first sample becomes mono"
    );
}

// Points past the end of the smpl chunk are 0, and the sample keeps its length (sections 9.2 and 9.3)
{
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
    check(
        audio.length === 100 &&
            audio.subarray(0, 50).every((v) => v === 0.5) &&
            audio.subarray(50).every((v) => v === 0),
        "a sample that ends past smpl keeps its length, with zeros after the chunk"
    );
}

// A loop point past the end of smpl is written as it is, without zero points to reach it
function sample(name: string, loopStart: number, loopEnd: number) {
    const s = new BasicSample(
        name,
        44_100,
        60,
        0,
        SampleTypes.monoSample,
        loopStart,
        loopEnd
    );
    const data = new Float32Array(100);
    for (let i = 0; i < data.length; i++) data[i] = Math.sin(i / 5) * 0.5;
    s.setAudioData(data, 44_100);
    return s;
}

/**
 * Finds a chunk by its name and gives its data.
 */
function findChunk(file: Uint8Array, id: string) {
    const name = [...id].map((c) => c.charCodeAt(0));
    for (let i = 0; i + 8 <= file.length; i++) {
        if (name.every((b, j) => file[i + j] === b)) {
            const size = new DataView(file.buffer).getUint32(i + 4, true);
            return file.subarray(i + 8, i + 8 + size);
        }
    }
    throw new Error(`No ${id} chunk.`);
}

const bank = new BasicSoundBank();
// The first loop ends far past the end of all the sample data, the second one fits
bank.addSamples(sample("far", 10, 5000), sample("near", 10, 90));
const file = new Uint8Array(bank.writeSF2());
const smplPoints = findChunk(file, "smpl").length / 2;
check(
    smplPoints === 2 * (100 + 46),
    `smpl holds only the samples and their 46 zero points (${smplPoints} points)`
);
const shdr = new DataView(findChunk(file, "shdr").slice().buffer);
for (let i = 0; i < 2; i++) {
    const offset = i * 46;
    const start = shdr.getUint32(offset + 20, true);
    const loopStart = shdr.getUint32(offset + 28, true);
    const loopEnd = shdr.getUint32(offset + 32, true);
    check(
        loopStart - start === 10 && loopEnd - start === (i === 0 ? 5000 : 90),
        `the loop points of sample ${i} keep their distance from its start`
    );
}

// The zero points don't change the samples
const read = SoundBankLoader.fromArrayBuffer(file.buffer);
check(
    read.samples[0].loopStart === 10 && read.samples[0].loopEnd === 5000,
    `the loop past the end of smpl reads back the same (${read.samples[0].loopStart} to ${read.samples[0].loopEnd})`
);
for (const [i, s] of read.samples.entries()) {
    const original = bank.samples[i].getAudioData();
    const audio = s.getAudioData();
    check(
        audio.length === 100 &&
            audio.every((v, j) => Math.abs(v - original[j]) < 1e-4),
        `sample ${i} reads back the same`
    );
}

finish("sf2_samples_test");
