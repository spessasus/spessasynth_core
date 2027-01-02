import { IndexedByteArray } from "../../../utils/indexed_array";
import { RIFFChunk } from "../../../utils/riff_chunk";
import { getStringBytes } from "../../../utils/byte_functions/string";
import {
    encodeLegacyText,
    encodeUTF8
} from "../../../utils/byte_functions/utf8";
import { ConsoleColors } from "../../../utils/other";
import { getSDTA } from "./sdta";
import { getSHDR } from "./shdr";
import {
    writeDword,
    writeLittleEndianIndexed,
    writeWord
} from "../../../utils/byte_functions/little_endian";
import { SpessaLog } from "../../../utils/loggin";
import { MOD_BYTE_SIZE, XMOD_BYTE_SIZE } from "../../basic_soundbank/modulator";
import type { ModulatorCurve } from "../../basic_soundbank/modulator_curve";
import type {
    ProgressFunction,
    SFeWriteOptions,
    SoundFont2WriteOptions
} from "../../types";
import type { SF2InfoFourCC } from "../../../utils/types";
import type { BasicSoundBank } from "../../basic_soundbank/basic_soundbank";
import type { ExtendedSF2Chunks, SoundFontWriteFormat } from "./types";
import { writeSF2Elements } from "./write_sf2_elements";
import { formatBankDate } from "../../../utils/date";
import {
    sf2NeedsDefaultModulators,
    toSF2Modulators
} from "../sf2_compatibility";

export const DEFAULT_SF2_WRITE_OPTIONS: SoundFont2WriteOptions = {
    writeDefaultModulators: true,
    writeExtendedLimits: true,
    software: "SpessaSynth" // ( ͡° ͜ʖ ͡°)
};

export const DEFAULT_SFE_WRITE_OPTIONS: SFeWriteOptions = {
    rf64: false,
    software: "SpessaSynth" // ( ͡° ͜ʖ ͡°)
};

/**
 * Writes the file in a log group, which closes even if writing fails.
 * @internal
 */
export function writeSF(...args: Parameters<typeof writeSFFile>) {
    SpessaLog.groupCollapsed("%cSaving soundbank...", ConsoleColors.info);
    try {
        return writeSFFile(...args);
    } finally {
        SpessaLog.groupEnd();
    }
}

/**
 * General writing function for SFe, SF2 and SF3.
 * @param bank the bank
 * @param format the format to write.
 * @param software software param
 * @param writeDefaultModulators SFe + SF2 compatible
 * @param writeExtendedLimits SFe + SF2 compatible
 * @param rf64 SFe Only
 * @param progressFunction called after each written sample
 */
function writeSFFile(
    bank: BasicSoundBank,
    format: SoundFontWriteFormat,
    software: string,
    writeDefaultModulators: boolean,
    writeExtendedLimits: boolean,
    rf64: boolean,
    progressFunction?: ProgressFunction
) {
    const isSFe = format === "sfe";
    SpessaLog.info("%cWriting INFO...", ConsoleColors.info);
    /**
     * Write INFO
     */
    const infoArrays: Uint8Array[] = [];

    const writeSF2Info = (type: SF2InfoFourCC, data?: string) => {
        if (data === undefined) return;

        const bytes = isSFe
            ? encodeUTF8(data)
            : encodeLegacyText(data, type === "ICMT" ? 65_535 : 255);
        // One or two zero bytes make the size even
        const out = new Uint8Array(bytes.length + 2 - (bytes.length % 2));
        out.set(bytes);
        infoArrays.push(...RIFFChunk.getParts(type, [out], rf64));
    };

    // Write info
    // Go with the SFSpec order (write functions auto skip if null)

    const info = bank.soundBankInfo;
    // Version writing needs special handling
    {
        // The version follows what is written, not what was loaded:
        // 4.0 for SFe, 3.0 for SF3 and 2.4 for SF2
        const ifilData = new IndexedByteArray(4);
        const major = isSFe ? 4 : format === "sf3" ? 3 : 2;
        writeWord(ifilData, major);
        writeWord(ifilData, major === 2 ? 4 : 0);
        infoArrays.push(RIFFChunk.write("ifil", ifilData, rf64));
    }
    // The spec requires isng. An SFe bank is made for the SFe 4 engine,
    // An SF2 file should not claim it and falls back to the SF2 default (SFe 4.0, section 9.1)
    const soundEngine =
        info.soundEngine && info.soundEngine !== "SFe 4"
            ? info.soundEngine
            : "EMU8000";
    writeSF2Info("isng", isSFe ? "SFe 4" : soundEngine);
    // The spec requires INAM, even if the name is empty
    writeSF2Info("INAM", info.name ?? "");
    // SFe has no ROM samples
    if (!isSFe) writeSF2Info("irom", info.romInfo);
    if (info.romVersion && !isSFe) {
        const ifilData = new IndexedByteArray(4);
        writeWord(ifilData, info.romVersion.major);
        writeWord(ifilData, info.romVersion.minor);
        infoArrays.push(RIFFChunk.write("iver", ifilData, rf64));
    }
    writeSF2Info("ICRD", formatBankDate(info.creationDate));
    writeSF2Info("IENG", info.engineer);
    writeSF2Info("IPRD", info.product);
    writeSF2Info("ICOP", info.copyright);
    // Special comment case: merge subject and comment
    const commentText = info.subject
        ? (info.comment ? info.comment + "\n" : "") + info.subject
        : info.comment;
    writeSF2Info("ICMT", commentText);
    writeSF2Info("ISFT", software);

    // SFe always writes its list
    const writeDMOD =
        writeDefaultModulators && (isSFe || sf2NeedsDefaultModulators(bank));

    // SFe custom curves: the bank's list, in order
    const curves = isSFe ? bank.customCurves : [];
    let curveIndex: ((curve: ModulatorCurve) => number) | undefined;
    if (isSFe) {
        const indexes = new Map<ModulatorCurve, number>();
        // A curve never has more than 65535 points, its constructor checks that
        for (const [i, curve] of curves.entries()) indexes.set(curve, i);
        curveIndex = (curve: ModulatorCurve) => {
            const index = indexes.get(curve);
            if (index === undefined) {
                throw new Error(
                    `The custom curve "${curve.toString()}" is used by a modulator but is not in the bank's customCurves.`
                );
            }
            return index;
        };
    }

    if (writeDMOD) {
        const mods = isSFe
            ? bank.defaultModulators.filter((m) => !m.isMissingCurve)
            : toSF2Modulators(bank.defaultModulators);
        SpessaLog.info(
            `%cWriting %c${mods.length}%c default modulators...`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
        const dmodSize = MOD_BYTE_SIZE + mods.length * MOD_BYTE_SIZE;
        const dmodData = new IndexedByteArray(dmodSize);
        for (const mod of mods) {
            mod.write(dmodData, isSFe);
        }

        // Terminal modulator, is zero
        writeLittleEndianIndexed(dmodData, 0, MOD_BYTE_SIZE);

        infoArrays.push(...RIFFChunk.getParts("DMOD", [dmodData], rf64));

        // SFe: the extended records of DMOD, one per modulator with the flag (a custom curve), then the terminal
        const customMods = mods.filter((m) => m.usesCustomCurve);
        if (curveIndex && customMods.length > 0) {
            const xmodData = new IndexedByteArray(
                (customMods.length + 1) * XMOD_BYTE_SIZE
            );
            for (const mod of customMods)
                mod.writeExtended(xmodData, curveIndex);
            infoArrays.push(...RIFFChunk.getParts("XMOD", [xmodData], rf64));
        }
    }

    if (curves.length > 0) {
        SpessaLog.info(
            `%cWriting %c${curves.length}%c custom curves...`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
        const size =
            4 + curves.reduce((sum, c) => sum + 42 + c.pointCount * 4, 0);
        const curvData = new IndexedByteArray(size);
        writeDword(curvData, curves.length);
        for (const c of curves) c.write(curvData);
        infoArrays.push(...RIFFChunk.getParts("CURV", [curvData], rf64));
    }

    // The first 20 bytes of a name are in pdta and the next 20 in xdta
    const nameLimit = isSFe || writeExtendedLimits ? 40 : 20;
    // Note:
    // https://github.com/spessasus/soundfont-proposals/blob/main/extended_limits.md
    SpessaLog.info("%cWriting instruments...", ConsoleColors.info);
    const instData = writeSF2Elements(
        bank,
        format,
        rf64,
        false,
        nameLimit,
        curveIndex
    );

    SpessaLog.info("%cWriting presets...", ConsoleColors.info);
    const presData = writeSF2Elements(
        bank,
        format,
        rf64,
        true,
        nameLimit,
        curveIndex
    );

    // The indices are checked before the samples are written, which can take long
    // A sample link above 16 bits needs xdta too
    const sampleIndexes = new Map(bank.samples.map((s, i) => [s, i]));
    const linkOverflow = bank.samples.some(
        (s) =>
            s.linkedSample !== undefined &&
            (sampleIndexes.get(s.linkedSample) ?? 0) > 0xff_ff
    );
    // Without xdta the indices must fit 16 bits, the names are cut to 20 bytes (SFe 4.0, section 9.1)
    if (
        !writeExtendedLimits &&
        (instData.indexOverflow || presData.indexOverflow || linkOverflow)
    ) {
        throw new Error(
            "The bank has more zones, generators, modulators or samples than 16-bit indices allow. Enable writeExtendedLimits to write it."
        );
    }
    SpessaLog.info("%cWriting SDTA...", ConsoleColors.info);
    // Write sdta
    const { sdta: sdtaChunk, addresses } = getSDTA(
        bank,
        format,
        rf64,
        progressFunction
    );

    SpessaLog.info("%cWriting PDTA...", ConsoleColors.info);
    // Write pdta
    SpessaLog.info("%cWriting SHDR...", ConsoleColors.info);
    const shdrChunk = getSHDR(bank, addresses, isSFe, rf64, nameLimit);

    const chunks: ExtendedSF2Chunks[] = [
        presData.hdr,
        presData.bag,
        presData.mod,
        presData.gen,
        instData.hdr,
        instData.bag,
        instData.mod,
        instData.gen,
        shdrChunk
    ];
    // Combine in the soundfont spec order
    const pdtaChunk = RIFFChunk.getParts(
        "pdta",
        chunks.map((c) => c.pdta),
        rf64,
        true
    );

    const writeXdta =
        // SFe always needs it (SFe 4.0, section 5.5)
        isSFe ||
        (writeExtendedLimits &&
            (instData.writeXdta ||
                presData.writeXdta ||
                linkOverflow ||
                [...bank.presets, ...bank.instruments, ...bank.samples].some(
                    (e) => encodeLegacyText(e.name, nameLimit).length > 20
                )));

    if (writeXdta) {
        SpessaLog.info("%cWriting the xdta chunk...", ConsoleColors.info);
        // https://github.com/spessasus/soundfont-proposals/blob/main/extended_limits.md
        infoArrays.push(
            ...RIFFChunk.getParts(
                "xdta",
                chunks.map((c) => c.xdta),
                rf64,
                true
            )
        );
    }

    const infoChunk = RIFFChunk.getParts("INFO", infoArrays, rf64, true);
    SpessaLog.info("%cWriting the output file...", ConsoleColors.info);
    const parts = [
        getStringBytes(isSFe ? "SFe4" : "sfbk"),
        ...infoChunk,
        ...sdtaChunk,
        ...pdtaChunk
    ];
    const size = parts.reduce((sum, p) => sum + p.length, 0);
    if (!rf64 && size > 0xff_ff_ff_ff) {
        throw new Error(
            isSFe
                ? "The file is over 4 GB. Enable rf64 to write it."
                : "The file is over 4 GB, which SF2 can't store. Write it as SFe with rf64 enabled instead."
        );
    }
    // Finally, combine everything
    const main = RIFFChunk.writeParts(rf64 ? "RIFS" : "RIFF", parts, rf64);
    SpessaLog.info(
        `%cSaved successfully! Final file size: %c${main.length}`,
        ConsoleColors.info,
        ConsoleColors.recognized
    );
    return main.buffer;
}
