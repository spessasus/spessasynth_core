/**
 * Loading song files as {@link BasicMIDI} instances: MIDI files and tracker modules.
 *
 * @group MIDI
 * @module
 */
import { BasicMIDI } from "../midi/basic_midi";
import { readBinaryString } from "../utils/byte_functions/string";
import { IndexedByteArray } from "../utils/indexed_array";
import { loadTrackerModule } from "./load_tracker_module";

/**
 * The first bytes of the files that {@link BasicMIDI.fromArrayBuffer} reads.
 */
const MIDI_HEADERS = new Set(["MThd", "RIFF", "XMF_"]);

/**
 * Loads a song from a file buffer.
 *
 * Currently supported formats are:
 *
 * - Everything {@link BasicMIDI.fromArrayBuffer} reads: SMF, RMIDI and XMF.
 * - Tracker modules (MOD, XM, S3M and IT), converted into MIDI with an embedded sound bank.
 *
 * @param buffer The binary file buffer to load.
 * @param fileName The _optional_ name of the file, will be used if the song does not have a name.
 * @returns The loaded song.
 */
export function fromArrayBuffer(buffer: ArrayBuffer, fileName = "") {
    const binary = new IndexedByteArray(buffer);
    if (!MIDI_HEADERS.has(readBinaryString(binary, 4))) {
        const midi = new BasicMIDI();
        if (loadTrackerModule(midi, binary, fileName)) return midi;
    }
    return BasicMIDI.fromArrayBuffer(buffer, fileName);
}

// noinspection JSUnusedGlobalSymbols
/**
 * Loads a song from a given file.
 * @param file The file to load.
 * @returns The loaded song.
 */
export async function fromFile(file: File) {
    return fromArrayBuffer(await file.arrayBuffer(), file.name);
}
