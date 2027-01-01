/**
 * Loading song files as {@link BasicMIDI} instances: MIDI files and tracker modules.
 *
 * @group MIDI
 * @module
 */
import { BasicMIDI } from "../midi/basic_midi";
import { parseSMFInternal } from "../midi/read/midi";
import { parseRMIDIInternal } from "../midi/read/rmidi";
import { loadXMF } from "../midi/read/xmf";
import { readBinaryString } from "../utils/byte_functions/string";
import { IndexedByteArray } from "../utils/indexed_array";
import { loadTrackerModule } from "./load_tracker_module";

/**
 * Loads a song from a file buffer.
 *
 * Currently supported formats are:
 *
 * - Standard MIDI Files (SMF).
 * - RIFF MIDI files (RMIDI), with their embedded sound bank.
 * - Extensible Music Format (XMF), with its embedded sound bank.
 * - Tracker modules (MOD, XM, S3M and IT), converted into MIDI with an embedded sound bank.
 *
 * @param buffer The binary file buffer to load.
 * @param fileName The _optional_ name of the file, will be used if the song does not have a name.
 * @returns The loaded song.
 */
export function fromArrayBuffer(buffer: ArrayBuffer, fileName = "") {
    const song = new BasicMIDI();
    const binary = new IndexedByteArray(buffer);
    switch (readBinaryString(binary, 4)) {
        case "RIFF": {
            // Possibly an RMID file (https://github.com/spessasus/sf2-rmidi-specification#readme)
            parseRMIDIInternal(song, binary, fileName);
            break;
        }

        case "XMF_": {
            loadXMF(song, binary, fileName);
            break;
        }

        case "MThd": {
            parseSMFInternal(song, binary, fileName);
            break;
        }

        default: {
            if (!loadTrackerModule(song, binary, fileName)) {
                throw new Error(
                    "Unknown song format. Expected a MIDI file (SMF, RMIDI or XMF) or a tracker module (MOD, XM, S3M or IT)."
                );
            }
        }
    }
    return song;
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
