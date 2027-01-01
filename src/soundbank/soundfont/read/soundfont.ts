import { IndexedByteArray } from "../../../utils/indexed_array";
import { readSamples } from "./samples";
import type { SF2InfoFourCC } from "../../../utils/types";
import type { SoundBankLoadOptions } from "../../types";
import { readLittleEndianIndexed } from "../../../utils/byte_functions/little_endian";
import { readGenerators } from "./generators";
import { applyPresetZones } from "./preset_zones";
import { readPresets } from "./presets";
import { readInstruments } from "./instruments";
import { readModulators } from "./modulators";
import { readCurves } from "./curves";
import { RIFFChunk } from "../../../utils/riff_chunk";
import { ConsoleColors } from "../../../utils/other";
import { SpessaLog } from "../../../utils/loggin";
import {
    readBinaryString,
    readBinaryStringIndexed
} from "../../../utils/byte_functions/string";
import { BasicSoundBank } from "../../basic_soundbank/basic_soundbank";
import { applyInstrumentZones } from "./instrument_zones";
import { readZoneIndexes } from "./zones";
import type { Generator } from "../../basic_soundbank/generator";
import { MOD_BYTE_SIZE, type Modulator } from "../../basic_soundbank/modulator";
import { fromSF2DefaultModulators, upgradeSF2Bank } from "../sf2_compatibility";
import { parseDateString, parseSFeDate } from "../../../utils/date";
import { readInfoText } from "../../../utils/byte_functions/utf8";
import { decodeName } from "../element_names";
import * as AudioFiles from "../../../utils/audio_files/audio_files";

/**
 * Soundfont.ts
 * purpose: parses a soundfont2 and sfe 4 file
 */

export class SoundFont2 extends BasicSoundBank {
    /**
     * Initializes a new SoundFont2 Parser and parses the given data array
     */
    public constructor(
        arrayBuffer: ArrayBuffer,
        options: SoundBankLoadOptions
    ) {
        // The type and the default modulators are set once they are known
        super("sf2", false);
        const mainFileArray = new IndexedByteArray(arrayBuffer);

        // Read RIFF header
        const fourCC = readBinaryString(mainFileArray, 4);
        this.verifyTexts(fourCC, ["RIFF", "RIFS"]);
        const rf64 = fourCC === "RIFS";
        if (rf64)
            SpessaLog.info("%cRIFF64 Detected!", ConsoleColors.recognized);

        // Read the main chunk (don't verify as we just did)
        RIFFChunk.read(mainFileArray, rf64, false);

        const type = readBinaryStringIndexed(mainFileArray, 4);
        const isSFe = type === "SFe4";
        this.verifyTexts(type, ["sfbk", "sfpk", "SFe4", "sfen"]);
        /*
        Some SF2Pack description:
        this is essentially sf2, but the entire smpl chunk is compressed (we only support Ogg Vorbis here)
        and the only other difference is that the main chunk isn't "sfbk" but rather "sfpk"
         */
        const isSF2Pack = type === "sfpk";
        // Unknown until the file says otherwise
        this.soundBankInfo.creationDate = undefined;

        // INFO
        const infoChunk = RIFFChunk.read(mainFileArray, rf64);
        this.verifyHeader(infoChunk, "LIST");
        const infoString = readBinaryStringIndexed(infoChunk.data, 4);
        this.verifyText(infoString, "INFO");

        let xdtaChunk: RIFFChunk | undefined;
        let dmodChunk: RIFFChunk | undefined;
        let curveChunk: RIFFChunk | undefined;
        let xmodChunk: RIFFChunk | undefined;
        // A second DMOD, XMOD, CURV or xdta makes an SFe file invalid (SFe 4.0, section 4.2).
        // In an SF2 file a second DMOD counts as missing and a second xdta-list makes them all ignored (section 9.2)
        const duplicates = new Array<string>();
        let hasISFe = false;

        let hasVersion = false;
        // Some files have a few zero bytes after the last chunk, too few for a header
        while (
            infoChunk.data.currentIndex + (rf64 ? 12 : 8) <=
            infoChunk.data.length
        ) {
            const chunk = RIFFChunk.read(infoChunk.data, rf64);
            const text = readInfoText(chunk.data, !isSFe);
            // Special cases
            const headerTyped = chunk.header as SF2InfoFourCC;
            switch (headerTyped) {
                case "ifil":
                case "iver": {
                    const major = readLittleEndianIndexed(chunk.data, 2);
                    const minor = readLittleEndianIndexed(chunk.data, 2);
                    if (headerTyped === "ifil") {
                        hasVersion = true;
                        this.soundBankInfo.version = {
                            major,
                            minor
                        };
                    } else if (!isSFe) {
                        this.soundBankInfo.romVersion = {
                            major,
                            minor
                        };
                    }
                    break;
                }

                // Dmod: default modulators
                case "DMOD": {
                    // Read after INFO, it depends on the version
                    if (dmodChunk) duplicates.push("DMOD");
                    dmodChunk = chunk;
                    break;
                }

                // SFe custom curves and the extended DMOD records
                case "CURV": {
                    if (curveChunk) duplicates.push("CURV");
                    curveChunk = chunk;
                    break;
                }

                case "XMOD": {
                    if (xmodChunk) duplicates.push("XMOD");
                    xmodChunk = chunk;
                    break;
                }

                case "LIST": {
                    // Possible xdta
                    const listType = readBinaryStringIndexed(chunk.data, 4);
                    if (listType === "xdta") {
                        if (xdtaChunk) duplicates.push("xdta");
                        SpessaLog.info(
                            "%cExtended SF2 found!",
                            ConsoleColors.recognized
                        );
                        xdtaChunk = chunk;
                    } else if (listType === "ISFe") {
                        hasISFe = true;
                    }
                    break;
                }

                case "ICRD": {
                    this.soundBankInfo.creationDate = isSFe
                        ? parseSFeDate(text)
                        : parseDateString(text);
                    break;
                }

                case "ISFT": {
                    this.soundBankInfo.software = text;
                    break;
                }

                case "IPRD": {
                    this.soundBankInfo.product = text;
                    break;
                }

                case "IENG": {
                    this.soundBankInfo.engineer = text;
                    break;
                }

                case "ICOP": {
                    this.soundBankInfo.copyright = text;
                    break;
                }

                case "INAM": {
                    this.soundBankInfo.name = text;
                    break;
                }

                case "ICMT": {
                    this.soundBankInfo.comment = text;
                    break;
                }

                case "irom": {
                    if (!isSFe) this.soundBankInfo.romInfo = text;
                    break;
                }

                case "isng": {
                    this.soundBankInfo.soundEngine = text;
                }
            }
        }
        this.printInfo();
        const { major, minor } = this.soundBankInfo.version;
        // Without ifil the version is the default one, which would name a version the file doesn't have
        if (isSFe && !hasVersion) {
            throw new Error("Invalid SFe file: the ifil chunk is missing.");
        }
        if (isSFe && major !== 4) {
            throw new Error(`SFe version ${major}.${minor} is not supported!`);
        }
        // The SFE Team's format, which is SF2 with extensions. The early drafts of SFe 4 used this type too
        if (type === "sfen" && major >= 4 && !hasISFe) {
            throw new Error(
                "This is an older revision of SFe. It is not supported!"
            );
        }
        if (isSFe && duplicates.length > 0) {
            throw new Error(
                `Invalid SFe file: more than one ${duplicates[0]} chunk.`
            );
        }
        if (duplicates.includes("DMOD")) {
            SpessaLog.warn("Ignoring the DMOD chunks: there is more than one.");
            dmodChunk = undefined;
        }
        if (duplicates.includes("xdta")) {
            SpessaLog.warn("Ignoring the xdta chunks: there is more than one.");
            xdtaChunk = undefined;
        }
        this.bankType = isSFe ? "sfe" : "sf2";
        const curves = isSFe && curveChunk ? readCurves(curveChunk) : [];
        // Modulators index the raw list, the bank keeps the valid curves
        for (const curve of curves) {
            if (curve) this.customCurves.push(curve);
        }
        // A DMOD that is not a whole number of 10-byte records is malformed.
        // An SFe file is rejected (SFe 4.0, section 7.3), an SF2 file is read as if it had no DMOD (the section 7.3 list, as section 9.2 says)
        if (dmodChunk && dmodChunk.data.length % MOD_BYTE_SIZE !== 0) {
            if (isSFe) {
                throw new Error(
                    `Invalid DMOD chunk: its size (${dmodChunk.data.length}) is not a multiple of 10 bytes.`
                );
            }
            SpessaLog.warn(
                `Ignoring the DMOD chunk: its size (${dmodChunk.data.length}) is not a multiple of 10 bytes.`
            );
            dmodChunk = undefined;
        }
        if (dmodChunk) {
            const read = readModulators(dmodChunk, isSFe, curves, xmodChunk);
            this.defaultModulators = isSFe
                ? read
                : fromSF2DefaultModulators(this, read);
        } else if (isSFe) {
            // SFe banks always carry their list
            throw new Error(
                "Invalid SFe file: the default modulators (DMOD) are missing."
            );
        } else {
            this.resetDefaultModulators();
        }
        // It has the lengths of the samples (SFe 4.0, section 5.5)
        if (isSFe && !xdtaChunk) {
            throw new Error("Invalid SFe file: the xdta chunk is missing.");
        }
        // https://github.com/spessasus/soundfont-proposals/blob/main/extended_limits.md
        const xChunks: Partial<{
            phdr: RIFFChunk;
            pbag: RIFFChunk;
            pmod: RIFFChunk;
            pgen: RIFFChunk;
            inst: RIFFChunk;
            ibag: RIFFChunk;
            imod: RIFFChunk;
            igen: RIFFChunk;
            shdr: RIFFChunk;
        }> = {};
        if (xdtaChunk !== undefined) {
            // Read the hydra chunks.
            const { data } = xdtaChunk;
            for (const key of [
                "phdr",
                "pbag",
                "pmod",
                "pgen",
                "inst",
                "ibag",
                "imod",
                "igen",
                "shdr"
            ] as const) {
                if (data.length - data.currentIndex < (rf64 ? 12 : 8)) break;
                xChunks[key] = RIFFChunk.read(data, rf64);
            }
        }

        // SDTA
        const sdtaChunk = RIFFChunk.read(mainFileArray, rf64, false);
        this.verifyHeader(sdtaChunk, "LIST");
        this.verifyText(readBinaryStringIndexed(mainFileArray, 4), "sdta");

        // Smpl
        SpessaLog.info("%cVerifying smpl chunk...", ConsoleColors.warn);
        const sampleDataChunk = RIFFChunk.read(mainFileArray, rf64, false);
        this.verifyHeader(sampleDataChunk, "smpl");
        let sampleData: IndexedByteArray | Float32Array;
        // SF2Pack: the entire data is compressed
        if (isSF2Pack) {
            SpessaLog.info(
                "%cSF2Pack detected, attempting to decode the smpl chunk...",
                ConsoleColors.info
            );
            let channels;
            try {
                channels = AudioFiles.decode(
                    new Uint8Array(
                        mainFileArray.buffer.slice(
                            mainFileArray.currentIndex,
                            mainFileArray.currentIndex +
                                sdtaChunk.size -
                                4 -
                                sdtaChunk.headerSize
                        )
                    )
                );
            } catch (error) {
                throw new Error(
                    `SF2Pack decoding error! ${AudioFiles.DECODING_HINT} Reason: ${(error as Error).message}`,
                    { cause: error }
                );
            }
            if (channels.length !== 1) {
                throw new Error(
                    `The encoded sample data must be mono, received ${channels.length} channels.`
                );
            }
            sampleData = channels[0];
            SpessaLog.info(
                `%cDecoded the smpl chunk! Length: %c${sampleData.length}`,
                ConsoleColors.info,
                ConsoleColors.value
            );
        } else {
            const start = mainFileArray.currentIndex;
            // Nothing after the chunk is sample data. A container outside it is silent in SFe,
            // And SF2 points past it are 0 (SFe 4.0, sections 6.3, 9.2 and 9.3).
            // So an SF2 file whose smpl size is too small loses the audio past it, as the spec asks.
            // An SF3 stream that crosses the end is cut there too and doesn't decode.
            // Checked on a few hundred SF2 and SF3 banks: none has a sample that ends past smpl, ROM samples aside
            sampleData = mainFileArray.subarray(
                start,
                start + sampleDataChunk.size
            );
        }

        SpessaLog.info(
            `%cSkipping sample chunk, length: %c${sdtaChunk.size - 4 - sdtaChunk.headerSize}`,
            ConsoleColors.info,
            ConsoleColors.value
        );
        mainFileArray.currentIndex += sdtaChunk.size - 4 - sdtaChunk.headerSize;

        // PDTA
        SpessaLog.info("%cLoading preset data chunk...", ConsoleColors.warn);
        const presetChunk = RIFFChunk.read(mainFileArray, rf64);
        this.verifyHeader(presetChunk, "LIST");
        this.verifyText(readBinaryStringIndexed(presetChunk.data, 4), "pdta");

        // Read the hydra chunks
        const phdrChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(phdrChunk, "phdr");

        const pbagChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(pbagChunk, "pbag");

        const pmodChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(pmodChunk, "pmod");

        const pgenChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(pgenChunk, "pgen");

        const instChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(instChunk, "inst");

        const ibagChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(ibagChunk, "ibag");

        const imodChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(imodChunk, "imod");

        const igenChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(igenChunk, "igen");

        const shdrChunk = RIFFChunk.read(presetChunk.data, rf64);
        this.verifyHeader(shdrChunk, "shdr");

        if (xdtaChunk !== undefined) {
            const pairs: [RIFFChunk | undefined, RIFFChunk, boolean][] = [
                [xChunks.phdr, phdrChunk, true],
                [xChunks.pbag, pbagChunk, true],
                [xChunks.pmod, pmodChunk, false],
                [xChunks.pgen, pgenChunk, false],
                [xChunks.inst, instChunk, true],
                [xChunks.ibag, ibagChunk, true],
                [xChunks.imod, imodChunk, false],
                [xChunks.igen, igenChunk, false],
                [xChunks.shdr, shdrChunk, true]
            ];
            if (
                pairs.some(
                    ([x, p, sameSize]) =>
                        x?.header !== p.header ||
                        // The data is shorter than the size if the file is cut off
                        (sameSize &&
                            (x.size !== p.size || x.data.length !== x.size))
                )
            ) {
                // Its samples could point at the wrong data (SFe 4.0, section 5.5)
                if (isSFe) {
                    throw new Error(
                        "Invalid XDTA chunk: The xdta chunk does not match the pdta chunk."
                    );
                }
                SpessaLog.warn(
                    "The xdta chunk does not match the pdta chunk, ignoring it."
                );
                xdtaChunk = undefined;
                for (const key of Object.keys(xChunks))
                    delete xChunks[key as keyof typeof xChunks];
            }
        }

        SpessaLog.info("%cParsing samples...", ConsoleColors.info);

        const samples = readSamples(
            shdrChunk,
            sampleData,
            options,
            isSFe,
            xChunks.shdr
        );
        for (const s of samples) s.name = decodeName(s.name, isSFe).trim();
        this.addElements(this.samples, samples);

        // Read modulators and generators
        const instrumentGenerators = readGenerators(igenChunk, isSFe);
        const instrumentModulators = readModulators(
            imodChunk,
            isSFe,
            curves,
            xChunks.imod
        );

        // Read the instruments
        // Keep the terminal record (EOI) when extending, the last zone count needs its index
        const extendInstruments = xdtaChunk !== undefined && !!xChunks.inst;
        const instruments = readInstruments(instChunk, extendInstruments);
        if (extendInstruments && xChunks.inst) {
            // Apply extensions to instruments
            const xInst = readInstruments(xChunks.inst, true);
            if (xInst.length === instruments.length) {
                for (const [i, inst] of instruments.entries()) {
                    if (inst.name.length === 20) inst.name += xInst[i].name;
                    inst.zoneStartIndex |= xInst[i].zoneStartIndex << 16;
                }
                // Adjust zone counts
                for (let i = 0; i < instruments.length - 1; i++) {
                    instruments[i].zonesCount =
                        instruments[i + 1].zoneStartIndex -
                        instruments[i].zoneStartIndex;
                }
            }
            // Remove EOI
            instruments.pop();
        }
        for (const i of instruments) i.name = decodeName(i.name, isSFe).trim();
        this.addElements(this.instruments, instruments);

        const ibagIndexes = readZoneIndexes(ibagChunk);

        if (xdtaChunk && xChunks.ibag) {
            const extraIndexes = readZoneIndexes(xChunks.ibag);
            for (let i = 0; i < ibagIndexes.mod.length; i++) {
                ibagIndexes.mod[i] |= extraIndexes.mod[i] << 16;
            }
            for (let i = 0; i < ibagIndexes.gen.length; i++) {
                ibagIndexes.gen[i] |= extraIndexes.gen[i] << 16;
            }
        }

        /**
         * Read all the instrument zones (and apply them)
         */
        applyInstrumentZones(
            ibagIndexes,
            instrumentGenerators,
            instrumentModulators,
            this.samples,
            instruments
        );

        // Read preset modulators and generators
        const presetGenerators: Generator[] = readGenerators(pgenChunk, isSFe);
        const presetModulators: Modulator[] = readModulators(
            pmodChunk,
            isSFe,
            curves,
            xChunks.pmod
        );

        // Read presets
        // Keep the terminal record (EOP) when extending, the last zone count needs its index
        const extendPresets = xdtaChunk !== undefined && !!xChunks.phdr;
        const presets = readPresets(phdrChunk, this, extendPresets);
        if (extendPresets && xChunks.phdr) {
            // Apply extensions to presets
            const xPreset = readPresets(xChunks.phdr, this, true);
            if (xPreset.length === presets.length) {
                for (const [i, pres] of presets.entries()) {
                    if (pres.name.length === 20) pres.name += xPreset[i].name;
                    pres.zoneStartIndex |= xPreset[i].zoneStartIndex << 16;
                }
                // Adjust zone counts
                for (let i = 0; i < presets.length - 1; i++) {
                    presets[i].zonesCount =
                        presets[i + 1].zoneStartIndex -
                        presets[i].zoneStartIndex;
                }
            }
            // Remove EOP
            presets.pop();
        }

        for (const p of presets) p.name = decodeName(p.name, isSFe).trim();
        this.addElements(this.presets, presets);

        const pbagIndexes = readZoneIndexes(pbagChunk);

        if (xdtaChunk && xChunks.pbag) {
            const extraIndexes = readZoneIndexes(xChunks.pbag);
            for (let i = 0; i < pbagIndexes.mod.length; i++) {
                pbagIndexes.mod[i] |= extraIndexes.mod[i] << 16;
            }
            for (let i = 0; i < pbagIndexes.gen.length; i++) {
                pbagIndexes.gen[i] |= extraIndexes.gen[i] << 16;
            }
        }

        applyPresetZones(
            pbagIndexes,
            presetGenerators,
            presetModulators,
            this.instruments,
            presets
        );

        // Convert to SFe
        if (!isSFe) upgradeSF2Bank(this, dmodChunk !== undefined);
        this.flush();
        SpessaLog.info(
            `%cParsing finished! %c"${this.soundBankInfo.name}"%c has %c${this.presets.length}%c presets,
        %c${this.instruments.length}%c instruments and %c${this.samples.length}%c samples.`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
    }

    protected verifyHeader(chunk: RIFFChunk, expected: string) {
        if (chunk.header !== expected) {
            this.parsingError(
                `Invalid chunk header! Expected "${expected}" got "${chunk.header}"`
            );
        }
    }

    protected verifyText(text: string, expected: string) {
        if (text !== expected) {
            this.parsingError(
                `Invalid FourCC: Expected "${expected}" got "${text}"`
            );
        }
    }

    protected verifyTexts(text: string, expected: string[]) {
        if (!expected.includes(text)) {
            this.parsingError(
                `Invalid FourCC: Expected ${expected.map((s) => `"${s}"`).join(", ")} but got "${text}"`
            );
        }
    }
}
