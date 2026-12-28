import { SpessaLog } from "../../utils/loggin";
import { IndexedByteArray } from "../../utils/indexed_array";
import { ConsoleColors } from "../../utils/other";
import type { BasicMIDI } from "../basic_midi";
import {
    readBinaryString,
    readBinaryStringIndexed
} from "../../utils/byte_functions/string";
import { RIFFChunk } from "../../utils/riff_chunk";
import { parseSMFInternal } from "./midi";
import type { RMIDInfoFourCC } from "../types";
import { MIDIControllers, MIDIMessageTypes } from "../enums";
import { readLittleEndian } from "../../utils/byte_functions/little_endian";

/**
 * Skips the zeros that some files have between or after their chunks.
 * @param data The data to read from.
 * @returns If a whole chunk header follows.
 */
function skipZeros(data: IndexedByteArray) {
    while (data.currentIndex < data.length && data[data.currentIndex] === 0) {
        data.currentIndex++;
    }
    // A RIFS header has a 64-bit size
    const headerSize =
        readBinaryString(data, 4, data.currentIndex) === "RIFS" ? 12 : 8;
    return data.currentIndex + headerSize <= data.length;
}

/**
 * Loads a RIFF MIDI File (RMIDI) from given binary data
 * @param outputMIDI The BasicMIDI instance to populate with the parsed MIDI data.
 * @param binaryData The IndexedByteArray containing the file data.
 * @param fileName The optional name of the file, will be used if the MIDI file does not have a name.
 */
export function parseRMIDIInternal(
    outputMIDI: BasicMIDI,
    binaryData: IndexedByteArray,
    fileName: string
) {
    // https://github.com/spessasus/sf2-rmidi-specification#readme
    // Skip size (we already verified "RIFF" if we're here)
    binaryData.currentIndex += 8;
    const rmid = readBinaryStringIndexed(binaryData, 4);
    if (rmid !== "RMID") {
        SpessaLog.groupEnd();
        throw new SyntaxError(
            `Invalid RMIDI Header! Expected "RMID", got "${rmid}"`
        );
    }
    const riff = RIFFChunk.read(binaryData);
    if (riff.header !== "data") {
        SpessaLog.groupEnd();
        throw new SyntaxError(
            `Invalid RMIDI Chunk header! Expected "data", got "${riff.header}"`
        );
    }
    // OutputMIDI is a rmid, load the midi into an array for parsing
    const smfFileBinary = riff.data;

    let isSF2RMIDI = false;
    let dbnk: number | undefined;
    // Load the remaining chunks (the embedded sound bank and the INFO list)
    while (skipZeros(binaryData)) {
        const startIndex = binaryData.currentIndex;
        // An SFe bank written with 64-bit sizes (RIFS) has a 12-byte header
        const rf64 = readBinaryString(binaryData, 4, startIndex) === "RIFS";
        const currentChunk = RIFFChunk.read(binaryData, rf64);
        // A name with a zero byte in it can't be written back
        if (currentChunk.header.length !== 4) {
            SpessaLog.warn(
                `Skipping a chunk with an invalid name: "${currentChunk.header}"`
            );
            continue;
        }
        if (currentChunk.header === "RIFF" || currentChunk.header === "RIFS") {
            const type = readBinaryStringIndexed(currentChunk.data, 4);
            // An SFe bank in a RIFF form is "SFe4" (the tracker modules embed one)
            if (
                type === "sfbk" ||
                type === "sfpk" ||
                type === "SFe4" ||
                type === "sfen" ||
                type === "DLS "
            ) {
                SpessaLog.info(
                    "%cFound embedded soundbank!",
                    ConsoleColors.recognized
                );
                outputMIDI.embeddedSoundBank = binaryData.slice(
                    startIndex,
                    startIndex + currentChunk.headerSize + currentChunk.size
                ).buffer;
                if (type === "DLS ") {
                    outputMIDI.isDLSRMIDI = true;
                } else {
                    isSF2RMIDI = true;
                }
            } else {
                SpessaLog.warn(`Unknown RIFF chunk: "${type}"`);
                // The spec says to keep chunks we don't know. A RIFS chunk keeps its 64-bit size
                outputMIDI.rmidiExtraChunks.file.push(
                    RIFFChunk.write(
                        currentChunk.header,
                        currentChunk.data,
                        rf64
                    )
                );
            }
        } else if (currentChunk.header === "LIST") {
            const type = readBinaryStringIndexed(currentChunk.data, 4);
            if (type === "INFO") {
                SpessaLog.info(
                    "%cFound RMIDI INFO chunk!",
                    ConsoleColors.recognized
                );
                // The size can claim more than the file has, the data ends with the file
                while (skipZeros(currentChunk.data)) {
                    const infoChunk = RIFFChunk.read(currentChunk.data);
                    if (infoChunk.header.length !== 4) {
                        SpessaLog.warn(
                            `Skipping an RMIDI Info chunk with an invalid name: "${infoChunk.header}"`
                        );
                        continue;
                    }
                    const headerTyped = infoChunk.header as RMIDInfoFourCC;
                    if (infoChunk.size === 0) {
                        // Empty chunks are illegal, drop them
                        SpessaLog.warn(
                            `Discarding empty RMIDI Info: ${headerTyped}`
                        );
                        continue;
                    }
                    // Copy since it is kept and the chunk is a view into the whole file
                    const infoData = infoChunk.data.slice();
                    switch (headerTyped) {
                        default: {
                            SpessaLog.warn(
                                `Unknown RMIDI Info: ${headerTyped as string}`
                            );
                            outputMIDI.rmidiExtraChunks.info.push(
                                RIFFChunk.write(infoChunk.header, infoData)
                            );
                            break;
                        }

                        case "INAM": {
                            outputMIDI.rmidiInfo.name = infoData;
                            break;
                        }

                        case "IALB": {
                            outputMIDI.rmidiInfo.album = infoData;
                            break;
                        }

                        case "IPRD": {
                            outputMIDI.rmidiInfo.album ??= infoData;
                            break;
                        }

                        case "ICRT":
                        case "ICRD": {
                            // Older RMIDIs written by spessasynth erroneously used ICRT instead of ICRD.
                            outputMIDI.rmidiInfo.creationDate = infoData;
                            break;
                        }

                        case "IART": {
                            outputMIDI.rmidiInfo.artist = infoData;
                            break;
                        }

                        case "IGNR": {
                            outputMIDI.rmidiInfo.genre = infoData;
                            break;
                        }

                        case "IPIC": {
                            outputMIDI.rmidiInfo.picture = infoData;
                            break;
                        }

                        case "ICOP": {
                            outputMIDI.rmidiInfo.copyright = infoData;
                            break;
                        }

                        case "ICMT": {
                            outputMIDI.rmidiInfo.comment = infoData;
                            break;
                        }

                        case "IENG": {
                            outputMIDI.rmidiInfo.engineer = infoData;
                            break;
                        }

                        case "ISFT": {
                            outputMIDI.rmidiInfo.software = infoData;
                            break;
                        }

                        case "ISBJ": {
                            outputMIDI.rmidiInfo.subject = infoData;
                            break;
                        }

                        case "IENC": {
                            outputMIDI.rmidiInfo.infoEncoding = infoData;
                            break;
                        }

                        case "MENC": {
                            outputMIDI.rmidiInfo.midiEncoding = infoData;
                            break;
                        }

                        case "DBNK": {
                            // Invalid offsets are treated as missing.
                            const offset =
                                infoData.length === 2
                                    ? readLittleEndian(infoData, 2)
                                    : undefined;
                            if (offset === undefined || offset > 127) {
                                SpessaLog.warn(
                                    `Invalid DBNK chunk (${offset ?? `${infoData.length} bytes`}), ignoring it.`
                                );
                                break;
                            }
                            dbnk = offset;
                            break;
                        }
                    }
                }
            } else {
                outputMIDI.rmidiExtraChunks.file.push(
                    RIFFChunk.write(currentChunk.header, currentChunk.data)
                );
            }
        } else {
            outputMIDI.rmidiExtraChunks.file.push(
                RIFFChunk.write(currentChunk.header, currentChunk.data)
            );
        }
    }

    // Send the extracted SMF to the parser
    parseSMFInternal(outputMIDI, smfFileBinary, fileName);

    if (outputMIDI.embeddedSoundBank === undefined) {
        // If no embedded bank, assume 0
        outputMIDI.bankOffset = 0;
    } else if (dbnk !== undefined) {
        outputMIDI.bankOffset = dbnk;
    } else if (isSF2RMIDI) {
        // Defaults to 1 according to the spec
        outputMIDI.bankOffset = 1;
    } else {
        // DLS: assume bank offset of 0 by default. If the song has any bank selects, then the offset is 1.
        const selectsBank = outputMIDI.tracks.some(({ events }) =>
            events.some(
                ({ statusByte, data }) =>
                    (statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
                    data[0] === MIDIControllers.bankSelect &&
                    data[1] !== 0 &&
                    data[1] !== 127
            )
        );
        if (selectsBank)
            SpessaLog.info(
                "%cDLS RMIDI with offset 1 detected!",
                ConsoleColors.recognized
            );
        outputMIDI.bankOffset = selectsBank ? 1 : 0;
    }
}
