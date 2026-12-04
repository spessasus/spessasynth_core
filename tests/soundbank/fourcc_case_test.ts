// The case of the fourCCs matters in every sound bank format
import { SoundBankLoader } from "../../src";
import {
    check,
    finish,
    makeBank,
    sineSample
} from "../synth/sfe/sfe_test_utils";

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
    ["SFe", bank.writeSFe(), ["RIFF", "sfen", "LIST", "INFO", "sdta", "pdta"]],
    ["DLS", bank.writeDLS(), ["RIFF", "DLS ", "lins", "wvpl"]]
];
for (const [name, buffer, fourCCs] of files) {
    const file = new Uint8Array(buffer);
    check(loads(file), `the ${name} file loads`);
    const text = Array.from(file, (b) => String.fromCodePoint(b)).join("");
    for (const fourCC of fourCCs) {
        const changed = file.slice();
        // The other case of the first letter
        changed[text.indexOf(fourCC)] ^= 0x20;
        check(!loads(changed), `${name}: the case of "${fourCC}" matters`);
    }
}

finish("fourcc_case_test");
