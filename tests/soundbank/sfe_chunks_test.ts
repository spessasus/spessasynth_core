// Assertion tests for the rules about the chunks of an SFe file (SFe 4.0, sections 4.2, 5.1, 5.2 and 5.5).
// The rules for DMOD and CURV have their own files.
import { describe, expect, test } from "vitest";
import { SoundBankLoader } from "../../src";
import { readBackSF2 } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { chunkData, findChunk, replaceInInfo } from "../utils/sf2_file";

const NAME = "ABCDEFGHIJKLMNOPQRSTuvwxyz0123";
const SAMPLE_HEADER_SIZE = 46;

const bank = makeBank(sineSample());
bank.presets[0].name = NAME;
const file = new Uint8Array(bank.writeSFe());
const view = new DataView(file.buffer);

const load = (changed: Uint8Array) =>
    SoundBankLoader.fromArrayBuffer(changed.slice().buffer);
// A list is found by its type, which is 8 bytes behind its start
const startOf = (id: string) => findChunk(file, id) - (id === "xdta" ? 8 : 0);
const endOf = (id: string) =>
    startOf(id) + 8 + view.getUint32(startOf(id) + 4, true);

describe("an SFe file", () => {
    test("loads as an SFe bank", () => {
        expect(load(file)).toMatchObject({
            type: "sfe",
            presets: [{ name: NAME }]
        });
    });

    for (const version of [3, 5])
        test(`is invalid with version ${version}`, () => {
            const changed = file.slice();
            changed[findChunk(file, "ifil") + 8] = version;
            expect(() => load(changed)).toThrow(
                `SFe version ${version}.0 is not supported`
            );
        });

    for (const id of ["DMOD", "XMOD", "CURV", "xdta"])
        test(`is invalid with a second ${id} chunk`, () => {
            const end = endOf(id);
            const chunk = file.slice(startOf(id), end);
            expect(() => load(replaceInInfo(file, end, end, chunk))).toThrow(
                `more than one ${id}`
            );
        });

    // It is the last chunk of the INFO list
    test("is invalid when xdta ends in the middle of its sample headers", () => {
        const end = endOf("xdta");
        const cut = replaceInInfo(file, end - SAMPLE_HEADER_SIZE, end);
        const size = new DataView(cut.buffer, startOf("xdta") + 4);
        size.setUint32(0, size.getUint32(0, true) - SAMPLE_HEADER_SIZE, true);
        expect(() => load(cut)).toThrow("does not match the pdta chunk");
    });

    test("has only zeros in the terminal sample header of xdta", () => {
        const headers = chunkData(file, "shdr", findChunk(file, "xdta"));
        expect(headers.slice(-SAMPLE_HEADER_SIZE)).toEqual(
            new Uint8Array(SAMPLE_HEADER_SIZE)
        );
    });
});

// The first 20 characters of a name are in pdta, the others in xdta
test("a zero byte in the first half of a name ends it", () => {
    const changed = file.slice();
    changed[findChunk(file, NAME.slice(0, 20)) + 10] = 0;
    expect(load(changed).presets[0].name).toBe(NAME.slice(0, 10));
});

describe("the sound engine (isng)", () => {
    const engineIn = (data: ArrayBuffer) =>
        String.fromCodePoint(...chunkData(new Uint8Array(data), "isng"));

    test("is always SFe 4 in an SFe file", () => {
        expect(bank.soundBankInfo.soundEngine).toBe("E-mu 10K2");
        expect(engineIn(bank.writeSFe())).toBe("SFe 4\0");
    });

    test("is the one of the bank in an SF2 file", () => {
        expect(engineIn(bank.writeSF2())).toBe("E-mu 10K2\0");
    });

    test("is never SFe 4 in an SF2 file", () => {
        const other = makeBank(sineSample());
        other.soundBankInfo.soundEngine = "SFe 4";
        expect(readBackSF2(other).soundBankInfo.soundEngine).toBe("EMU8000");
    });
});
