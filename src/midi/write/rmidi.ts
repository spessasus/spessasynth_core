import { IndexedByteArray } from "../../utils/indexed_array";
import { RIFFChunk } from "../../utils/riff_chunk";
import { getStringBytes } from "../../utils/byte_functions/string";
import { ConsoleColors } from "../../utils/other";
import { writeLittleEndianIndexed } from "../../utils/byte_functions/little_endian";
import type { RMIDInfoData, RMIDIWriteOptions } from "../types";
import type { BasicMIDI } from "../basic_midi";
import { SpessaLog } from "../../utils/loggin";
import { correctBankOffsetInternal } from "./bank_offset/correct_bank_offset";
import { RMIDI_INFO_CHUNKS } from "../rmidi_info";

const DEFAULT_COPYRIGHT = "Created using SpessaSynth";

export const DEFAULT_RMIDI_WRITE_OPTIONS: RMIDIWriteOptions = {
    bankOffset: undefined,
    metadata: {},
    correctBankOffset: true,
    soundBank: undefined
};

/**
 * Writes an RMIDI file.
 * @param mid The MIDI to write. It gets changed, so pass a copy.
 * @param soundBankBinary The binary sound bank to embed into the file.
 * @param options Extra options for writing the file.
 * @returns the binary data
 */
export function writeRMIDIInternal(
    mid: BasicMIDI,
    soundBankBinary: ArrayBuffer,
    options: RMIDIWriteOptions
) {
    const { correctBankOffset, soundBank } = options;
    const offset =
        options.bankOffset ??
        (correctBankOffset && soundBank ? 0 : mid.bankOffset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 127) {
        throw new Error(
            `Invalid bank offset: ${offset}. It must be an integer between 0 and 127.`
        );
    }
    // Copy to avoid modifying the defaults or the caller's object
    const metadata = { ...options.metadata };
    SpessaLog.group("%cWriting the RMIDI File...", ConsoleColors.info);
    SpessaLog.info("metadata", metadata);
    SpessaLog.info("Initial bank offset", mid.bankOffset);
    if (correctBankOffset) {
        if (soundBank) {
            correctBankOffsetInternal(mid, offset, soundBank);
        } else {
            SpessaLog.warn(
                "No sound bank provided, skipping the bank offset correction."
            );
        }
    }
    const newMid = new IndexedByteArray(mid.writeMIDI());

    // Apply metadata
    metadata.name ??= mid.getName();
    metadata.creationDate ??= new Date();
    metadata.copyright ??= DEFAULT_COPYRIGHT;
    metadata.software ??= "SpessaSynth";

    for (const [key, value] of Object.entries(metadata) as [
        keyof RMIDInfoData,
        RMIDInfoData[keyof RMIDInfoData]
    ][]) {
        if (value) mid.setRMIDInfo(key, value);
    }

    // Info data for RMID
    const infoContent: Uint8Array[] = [];
    for (const [field, data] of Object.entries(mid.rmidiInfo)) {
        // Empty chunks are illegal!
        if (data.length === 0) continue;
        const chunks = RMIDI_INFO_CHUNKS[field as keyof RMIDInfoData];
        for (const chunk of chunks)
            infoContent.push(RIFFChunk.write(chunk, data));
    }

    // Bank offset
    const DBNK = new IndexedByteArray(2);
    writeLittleEndianIndexed(DBNK, offset, 2);
    infoContent.push(
        RIFFChunk.write("DBNK", DBNK),
        // Preserve unknown
        ...mid.rmidiExtraChunks.info
    );

    // Combine and write out
    SpessaLog.info("%cFinished!", ConsoleColors.info);
    SpessaLog.groupEnd();
    return RIFFChunk.writeParts("RIFF", [
        getStringBytes("RMID"),
        RIFFChunk.write("data", newMid),
        RIFFChunk.writeParts("INFO", infoContent, false, true),
        new IndexedByteArray(soundBankBinary),
        ...mid.rmidiExtraChunks.file
    ]).buffer;
}
