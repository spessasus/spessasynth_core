// The INFO list of SFe files: zero bytes at its end and a missing ifil, with 32-bit and 64-bit sizes
import { BasicSoundBank, SoundBankLoader, SpessaLog } from "../../src";
import { check, finish } from "../synth/sfe/sfe_test_utils";
import { buildTestFile } from "./sfe_file_builder";

SpessaLog.setLogLevel(false, false, false);

const ascii = (data: Uint8Array, offset: number) =>
    String.fromCharCode(...data.subarray(offset, offset + 4));

function writeSize(
    data: Uint8Array,
    offset: number,
    size: number,
    rf64: boolean
) {
    const view = new DataView(data.buffer, data.byteOffset);
    if (rf64) view.setBigUint64(offset, BigInt(size), true);
    else view.setUint32(offset, size, true);
}

/**
 * Rebuilds the file with the content of its INFO list (after "INFO") changed, and fixes the sizes.
 */
function editInfo(file: ArrayBuffer, edit: (info: Uint8Array) => Uint8Array) {
    const data = new Uint8Array(file);
    const rf64 = ascii(data, 0) === "RIFS";
    const headerSize = rf64 ? 12 : 8;
    const list = headerSize + 4;
    if (
        ascii(data, list) !== "LIST" ||
        ascii(data, list + headerSize) !== "INFO"
    ) {
        throw new Error("The INFO list is not the first chunk.");
    }
    const view = new DataView(file);
    const listSize = rf64
        ? Number(view.getBigUint64(list + 4, true))
        : view.getUint32(list + 4, true);
    const contentStart = list + headerSize + 4;
    const end = list + headerSize + listSize;
    const content = edit(data.slice(contentStart, end));
    const out = new Uint8Array(
        contentStart + content.length + data.length - end
    );
    out.set(data.subarray(0, contentStart));
    out.set(content, contentStart);
    out.set(data.subarray(end), contentStart + content.length);
    writeSize(out, list + 4, content.length + 4, rf64);
    writeSize(out, 4, out.length - headerSize, rf64);
    return out.buffer;
}

function load(file: ArrayBuffer) {
    try {
        return SoundBankLoader.fromArrayBuffer(file);
    } catch (error) {
        return error as Error;
    }
}

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);

for (const rf64 of [false, true]) {
    const sizes = rf64 ? "64-bit" : "32-bit";
    const file = bank.writeSFe({ rf64 });
    check(!(load(file) instanceof Error), `the ${sizes} file loads`);

    // Some writers leave zeros after the last INFO chunk
    for (const zeros of [2, 4, 8, 12, 16]) {
        const padded = editInfo(file, (info) => {
            const out = new Uint8Array(info.length + zeros);
            out.set(info);
            return out;
        });
        const result = load(padded);
        check(
            !(result instanceof Error),
            `the ${sizes} file loads with ${zeros} zero bytes at the end of INFO` +
                (result instanceof Error ? ` (${result.message})` : "")
        );
    }

    // An SFe file must have ifil, the error should say that and not name a version
    const noVersion = editInfo(file, (info) => {
        const headerSize = rf64 ? 12 : 8;
        let offset = 0;
        while (offset < info.length) {
            const view = new DataView(info.buffer, info.byteOffset);
            const size = rf64
                ? Number(view.getBigUint64(offset + 4, true))
                : view.getUint32(offset + 4, true);
            const next = offset + headerSize + size + (size % 2);
            if (ascii(info, offset) === "ifil") {
                const out = new Uint8Array(info.length - (next - offset));
                out.set(info.subarray(0, offset));
                out.set(info.subarray(next), offset);
                return out;
            }
            offset = next;
        }
        throw new Error("No ifil chunk.");
    });
    const result = load(noVersion);
    check(
        result instanceof Error && result.message.includes("ifil"),
        `a ${sizes} file without ifil is refused for that reason` +
            (result instanceof Error ? ` (${result.message})` : "")
    );
}

// A second DMOD or xdta-list in an SF2 file (SFe 4.0, section 9.2)
{
    const name = "a sample name with 30 letters";
    const build = (info: [string, Uint8Array][], xdta: "none" | "sound") =>
        buildTestFile({
            form: "sfbk",
            xdta,
            info,
            smpl: new Uint8Array(292),
            samples: [{ start: 0, end: 100, name }]
        });
    // The INFO sub-chunks of a file built with 32-bit sizes
    const infoChunks = (file: ArrayBuffer) => {
        const data = new Uint8Array(file);
        const view = new DataView(file);
        const chunks = new Map<string, Uint8Array>();
        const end = 20 + view.getUint32(16, true) - 4;
        for (let offset = 24; offset < end;) {
            const size = view.getUint32(offset + 4, true);
            const id = ascii(data, offset);
            const key = id === "LIST" ? ascii(data, offset + 8) : id;
            chunks.set(key, data.slice(offset + 8, offset + 8 + size));
            offset += 8 + size + (size % 2);
        }
        return chunks;
    };
    const xdta = infoChunks(build([], "sound")).get("xdta")!;
    const emptyDMOD = new Uint8Array(10);

    const one = SoundBankLoader.fromArrayBuffer(build([], "sound"));
    check(
        one.samples[0].name === name && one.defaultModulators.length === 0,
        "an SF2 file with one xdta-list and an empty DMOD keeps both"
    );
    const twoDMOD = SoundBankLoader.fromArrayBuffer(
        build([["DMOD", emptyDMOD]], "none")
    );
    check(
        twoDMOD.defaultModulators.length ===
            new BasicSoundBank().defaultModulators.length,
        "a second DMOD counts as missing, so the bank gets the default list"
    );
    const twoXdta = SoundBankLoader.fromArrayBuffer(
        build([["LIST", xdta]], "sound")
    );
    check(
        twoXdta.samples[0].name === name.slice(0, 20),
        `a second xdta-list makes both ignored (name "${twoXdta.samples[0].name}")`
    );
}

finish("info_chunk_test");
