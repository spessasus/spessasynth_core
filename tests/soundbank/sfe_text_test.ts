// UTF-8 text in sound banks (SFe 4.0, sections 5.6 and 9)
import { expect, test } from "vitest";
import { BasicSoundBank, SoundBankLoader } from "../../src";
import {
    decodeUTF8,
    encodeLegacyText,
    encodeUTF8,
    readInfoText
} from "../../src/utils/byte_functions/utf8";
import { makeBank, sineSample } from "../synth/sfe/sfe_test_utils";
import { buildTestFile } from "./sfe_file_builder";

// The core functions exist because the audio worklet has no TextDecoder and TextEncoder.
// Here in Node.js they must give the same results
const lenient = new TextDecoder("utf-8", { ignoreBOM: true });
const strict = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });

function decodeInNode(bytes: Uint8Array) {
    let valid = true;
    try {
        strict.decode(bytes);
    } catch {
        valid = false;
    }
    return { text: lenient.decode(bytes), valid };
}

/**
 * Random numbers that are the same in every run.
 */
function makeRandom() {
    let seed = 1;
    return (max: number) => {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
        return (seed >> 8) % max;
    };
}

const decodeCases: [string, number[]][] = [
    ["ASCII", [0x53, 0x46, 0x65]],
    ["two bytes", [0xc3, 0xa9]],
    ["three bytes", [0xe6, 0x97, 0xa5, 0xe6, 0x9c, 0xac]],
    ["four bytes", [0xf0, 0x9f, 0x8e, 0xb9]],
    ["a lone continuation byte", [0x41, 0x80, 0x42]],
    ["an overlong form", [0xc0, 0xaf]],
    ["a cut sequence", [0xe6, 0x97]],
    ["a cut sequence before a letter", [0xf0, 0x9f, 0x41]],
    ["a surrogate", [0xed, 0xa0, 0x80]],
    ["above U+10FFFF", [0xf4, 0x90, 0x80, 0x80]],
    ["a byte order mark", [0xef, 0xbb, 0xbf, 0x41]]
];

for (const [name, list] of decodeCases) {
    test(`decodes ${name} like TextDecoder`, () => {
        const bytes = new Uint8Array(list);
        expect(decodeUTF8(bytes)).toEqual(decodeInNode(bytes));
    });
}

test("decodes 100000 random byte strings like TextDecoder", () => {
    const random = makeRandom();
    const wrong = new Array<Uint8Array>();
    for (let i = 0; i < 100_000; i++) {
        // Mostly from the ranges that start or continue a sequence
        const bytes = new Uint8Array(random(8) + 1);
        for (let b = 0; b < bytes.length; b++) {
            bytes[b] = random(4) === 0 ? random(128) : 128 + random(128);
        }
        const { text, valid } = decodeUTF8(bytes);
        const expected = decodeInNode(bytes);
        if (text !== expected.text || valid !== expected.valid)
            wrong.push(bytes);
    }
    expect(wrong).toEqual([]);
});

for (const text of [
    "SFe",
    "Zażółć gęślą jaźń",
    "日本",
    "🎹 piano",
    "lone \u{D800} surrogate",
    "reversed \u{DC00}\u{D800}",
    "ends with \u{D83C}"
]) {
    test(`encodes ${JSON.stringify(text)} like TextEncoder`, () => {
        expect(encodeUTF8(text)).toEqual(new TextEncoder().encode(text));
    });
}

test("INFO text keeps its characters in every format", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    const info = bank.soundBankInfo;
    info.name = "Zażółć 🎹";
    // The 256th byte of the engineer text is in the middle of a character
    info.engineer = `${"a".repeat(254)}żżż`;
    info.comment = "ż".repeat(40_000);
    const sfe = bank.writeSFe();
    const sf2 = bank.writeSF2();
    // The size of an INFO chunk in the SF2 file
    const infoChunk = (id: string) => {
        const i = Buffer.from(sf2).indexOf(id);
        return i === -1 ? undefined : new DataView(sf2).getUint32(i + 4, true);
    };
    const sfeInfo = SoundBankLoader.fromArrayBuffer(sfe).soundBankInfo;
    const sf2Info = SoundBankLoader.fromArrayBuffer(sf2).soundBankInfo;
    expect(sfeInfo, "SFe keeps long text outside ASCII").toMatchObject({
        name: info.name,
        engineer: info.engineer,
        comment: info.comment
    });
    expect(sf2Info, "SF2 text is cut between characters").toMatchObject({
        name: info.name,
        engineer: "a".repeat(254),
        comment: "ż".repeat(32_767)
    });
    // It fits the limits together with its zero bytes
    expect(infoChunk("IENG")).toBe(256);
    expect(infoChunk("ICMT")).toBe(65_536);

    const dls = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    const dlsInfo = dls.soundBankInfo;
    expect(dlsInfo, "DLS keeps text outside ASCII").toMatchObject({
        name: info.name,
        comment: info.comment
    });
    expect(
        SoundBankLoader.fromArrayBuffer(dls.writeSFe()).soundBankInfo.name,
        "also when it's written as SFe afterward"
    ).toBe(info.name);

    // Old SF2 files hold Latin-1
    info.name = "Cafe";
    const latin1 = new Uint8Array(bank.writeSF2());
    const name = Buffer.from(latin1).indexOf("Cafe");
    latin1[name + 3] = 0xe9;
    expect(
        SoundBankLoader.fromArrayBuffer(latin1.buffer).soundBankInfo.name,
        "SF2 text that is not UTF-8 is read as Latin-1"
    ).toBe("Café");
    // Shift-JIS text is read as Latin-1, but it must keep its bytes when the bank is saved
    const shiftJIS = [0x93, 0xfa, 0x96, 0x7b];
    latin1.set(shiftJIS, name);
    const japanese = SoundBankLoader.fromArrayBuffer(latin1.buffer);
    for (const file of [japanese.writeSF2(), japanese.writeDLS()]) {
        expect(
            Buffer.from(file).includes(Buffer.from(shiftJIS)),
            "text in an unknown encoding keeps its bytes"
        ).toBe(true);
    }
    const latin1DLS = new Uint8Array(bank.writeDLS());
    // The last one is in the INFO list
    const dlsName = Buffer.from(
        latin1DLS.buffer,
        latin1DLS.byteOffset,
        latin1DLS.byteLength
    ).lastIndexOf("Cafe");
    latin1DLS[dlsName + 3] = 0xe9;
    expect(
        SoundBankLoader.fromArrayBuffer(latin1DLS.buffer).soundBankInfo.name,
        "and so is DLS text"
    ).toBe("Café");
});

test("text in SF2 and DLS files is Latin-1 if it fits, and UTF-8 otherwise", () => {
    const copyright = [0xa9, 0x20, 0x32, 0x30, 0x32, 0x36];
    const japanese = [...encodeUTF8("日本")];
    const bank = SoundBankLoader.fromArrayBuffer(
        buildTestFile({
            form: "sfbk",
            smpl: new Uint8Array(400),
            samples: [{ start: 0, end: 10 }],
            info: [
                // UTF-8 text that fits Latin-1
                ["IENG", new Uint8Array([0xc3, 0xa9, 0x41, 0x41, 0, 0])],
                ["ICOP", new Uint8Array([...copyright, 0, 0])],
                ["ICMT", new Uint8Array([...japanese, 0, 0])]
            ]
        })
    );
    const dls = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    for (const [name, file] of [
        ["SF2", bank.writeSF2()],
        ["DLS", bank.writeDLS()],
        ["SF2 from DLS", dls.writeSF2()],
        ["DLS from DLS", dls.writeDLS()]
    ] as const) {
        const bytes = Buffer.from(file);
        expect(
            [copyright, japanese, [0xe9, 0x41, 0x41]].map((text) =>
                bytes.includes(Buffer.from(text))
            ),
            `${name} has Latin-1 text if it fits, and UTF-8 otherwise`
        ).toEqual([true, true, true]);
        const info = SoundBankLoader.fromArrayBuffer(file).soundBankInfo;
        expect(info, `${name} reads the same text back`).toMatchObject({
            engineer: "éAA",
            copyright: "© 2026",
            comment: "日本"
        });
    }
});

test("DLS names are written and read like the INFO text", () => {
    const bank = makeBank(sineSample());
    bank.presets[0].name = "日本";
    bank.instruments[0].name = "日本";
    bank.samples[0].name = "Zażółć";
    const dls = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    // DLS keeps names outside Latin-1
    expect(dls.presets[0].name).toBe("日本");
    expect(dls.instruments[0].name).toBe("日本");
    expect(dls.samples[0].name).toBe("Zażółć");

    bank.presets[0].name = "Café";
    bank.samples[0].name = "Crème";
    const file = new Uint8Array(bank.writeDLS());
    const bytes = Buffer.from(file);
    const read = SoundBankLoader.fromArrayBuffer(file.slice().buffer);
    // DLS names are Latin-1 if they fit
    expect(bytes.includes(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x43, 0x72, 0xe8, 0x6d, 0x65, 0]))).toBe(
        true
    );
    expect(read.presets[0].name).toBe("Café");
    expect(read.samples[0].name).toBe("Crème");

    // Shift-JIS is read as Latin-1, and keeps its bytes when the bank is saved
    const shiftJIS = [0x93, 0xfa, 0x96, 0x7b];
    file.set(shiftJIS, bytes.indexOf("Caf"));
    const japanese = SoundBankLoader.fromArrayBuffer(file.slice().buffer);
    // A DLS name in an unknown encoding keeps its bytes
    expect(japanese.presets[0].name).toBe("\u{93}ú\u{96}{");
    expect(
        Buffer.from(japanese.writeDLS()).includes(Buffer.from(shiftJIS))
    ).toBe(true);
});

test("cutting text to the SF2 limits never changes how the rest is read", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    bank.soundBankInfo.name = `Ã©${"a".repeat(300)}é`;
    const { name } = SoundBankLoader.fromArrayBuffer(
        bank.writeSF2()
    ).soundBankInfo;
    expect(name, "a cut name keeps its start").toMatch(/^Ã©aaa/);

    const letters = ["a", "é", "Ã", "©", "\u{A0}", "ż", "日", "🎹"];
    const random = makeRandom();
    const wrong = new Array<string>();
    for (let i = 0; i < 20_000; i++) {
        let text = "";
        for (let n = random(12); n >= 0; n--) text += letters[random(8)];
        const limit = 1 + random(14);
        const bytes = encodeLegacyText(text, limit);
        if (bytes.length > limit || !text.startsWith(readInfoText(bytes)))
            wrong.push(text);
    }
    expect(wrong, "the texts that don't read back").toEqual([]);
});

// A character above U+00FF is written as "?" and not as its low byte, which could end the name
test("names have one byte for each character, and SFe names are ASCII (section 5.6)", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    bank.samples[0].name = "Ālpha 日本";
    bank.instruments[0].name = "Ālpha";
    bank.presets[0].name = "Ālpha";
    for (const [format, file] of [
        ["SF2", bank.writeSF2()],
        ["SFe", bank.writeSFe()]
    ] as const) {
        const read = SoundBankLoader.fromArrayBuffer(file);
        const text = `${format} names get "?" for characters above U+00FF`;
        expect(read.samples[0].name, text).toBe("?lpha ??");
        expect(
            read.instruments.map((i) => i.name),
            text
        ).toContain("?lpha");
        expect(
            read.presets.map((p) => p.name),
            text
        ).toContain("?lpha");
    }
});
