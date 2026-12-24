// The case of the fourCCs matters in every sound bank format
import { expect, test } from "vitest";
import { SoundBankLoader } from "../../src";
import { makeBank, sineSample } from "../synth/sfe/sfe_test_utils";

const bank = makeBank(sineSample());

const loads = (file: Uint8Array) => {
    try {
        SoundBankLoader.fromArrayBuffer(file.slice().buffer);
        return true;
    } catch {
        return false;
    }
};

const files: [string, ArrayBuffer, string[]][] = [
    ["SF2", bank.writeSF2(), ["RIFF", "sfbk", "LIST", "INFO", "sdta", "pdta"]],
    ["SFe", bank.writeSFe(), ["RIFF", "SFe4", "LIST", "INFO", "sdta", "pdta"]],
    ["DLS", bank.writeDLS(), ["RIFF", "DLS ", "lins", "wvpl"]]
];

for (const [name, buffer, fourCCs] of files) {
    test(`the case of the fourCCs in the ${name} file matters`, () => {
        const file = new Uint8Array(buffer);
        expect(loads(file), "the file loads as it is").toBe(true);
        const text = Array.from(file, (b) => String.fromCodePoint(b)).join("");
        for (const fourCC of fourCCs) {
            const changed = file.slice();
            // The other case of the first letter
            changed[text.indexOf(fourCC)] ^= 0x20;
            expect(loads(changed), `"${fourCC}" in the other case`).toBe(false);
        }
    });
}
