import type { MIDIPatchFull } from "./midi_patch";
import type { GenericRange } from "../utils/types";
import type { PresetsWithKeyCombinations } from "./types";
import {
    getStringBytes,
    readBinaryString
} from "../utils/byte_functions/string";
import { parseDateString, toISODateString } from "../utils/date";
import { fillWithDefaults } from "../utils/fill_with_defaults";
import { IndexedByteArray } from "../utils/indexed_array";
import { SpessaLog } from "../utils/loggin";
import { MIDIMessage } from "./midi_message";
import { getNoteTimesInternal } from "./midi_tools/get_note_times";
import { parseTracks } from "./midi_tools/parse_tracks";
import { MIDIEditor } from "./midi_tools/midi_editor/midi_editor";
import type { MIDIModification } from "./midi_tools/midi_editor/types";
import { getUsedProgramsAndKeys } from "./midi_tools/used_programs_and_keys";
import { MIDITrack } from "./midi_track";
import { parseSMFInternal } from "./read/midi";
import { parseRMIDIInternal } from "./read/rmidi";
import { loadXMF } from "./read/xmf";
import type {
    CallableSoundBank,
    MIDIFormat,
    MIDILoop,
    NoteTime,
    RMIDInfoData,
    RMIDIWriteOptions,
    TempoChange,
    TimelineEvent
} from "./types";
import { writeMIDIInternal } from "./write/midi";
import { DEFAULT_RMIDI_WRITE_OPTIONS, writeRMIDIInternal } from "./write/rmidi";

/**
 * BasicMIDI is the base of a complete MIDI file.
 * It represents a single MIDI sequence, with an optional sound bank attached to it.
 *
 * Initialize the class using {@link BasicMIDI.fromArrayBuffer}.
 *
 * @group MIDI
 */
export class BasicMIDI {
    /**
     * The tracks in the sequence, represented as an array of {@link MIDITrack}.
     */
    public tracks: MIDITrack[] = [];

    /**
     * A flattened, time‑sorted list of all events in the MIDI sequence.
     * The order between the tracks is preserved.
     * Each entry points to the event's track number and its index within that track.
     *
     * > **Tip**
     * >
     * > This is the recommended way of iterating over the MIDI sequence's events.
     *
     * > **Warning**
     * >
     * > Do not change this array.
     * > If you need to edit the file while iterating over it,
     * > consider using {@link BasicMIDI.iterate} instead.
     */
    public readonly timeline: readonly Readonly<TimelineEvent>[] = [];
    /**
     * Counts the timeline rebuilds, so a sequencer playing this song notices an edit.
     * @internal
     */
    public timelineVersion = 0;

    /**
     * The time division of the MIDI file. The amount of MIDI ticks per beat, usually 480 ticks.
     * Essentially the resolution of the file.
     *
     * For example a time division of 1 would mean that one MIDI tick (the smallest time unit) lasts one beat,
     * so no shorter notes can be stored in the file.
     */
    public timeDivision = 480;

    /**
     * The duration of the sequence, in seconds.
     *
     * > **Note**
     * >
     * > The MIDI file's duration is the start of the file to {@link BasicMIDI.lastVoiceEventTick}.
     * > To alter the end time,
     * > add a controller change (preferably an unused CC, like CC#50) at the time you want the file to end,
     * > then run {@link BasicMIDI.flush}
     */
    public duration = 0;

    /**
     * The tempo changes in the sequence, ordered from the last change to the first.
     * Each change is represented by an object with a MIDI tick position and a tempo value in beats per minute.
     *
     * It will always contain at least one tempo change (the default 120BPM at zero ticks).
     *
     * @example
     *
     * ```ts
     * [
     *     {
     *         tempo: 140 // tempo in BPM ,
     *         ticks: 5437 // absolute amount of MIDI Ticks from the start
     *     },
     *
     *     // ...
     *
     *     {
     *         // the default tempo change
     *         tempo: 120,
     *         ticks: 0
     *     }
     * ];
     * ```
     */
    public tempoChanges: TempoChange[] = [{ ticks: 0, tempo: 120 }];

    /**
     * Any extra metadata found in the file.
     * These messages were deemed "interesting" by the parsing algorithm
     * and can be displayed by the MIDI player as some form of metadata.
     */
    public extraMetadata: MIDIMessage[] = [];

    /**
     * An array containing the lyrics of the sequence.
     */
    public lyrics: MIDIMessage[] = [];

    /**
     * The MIDI tick time of the first note-on event in the MIDI sequence with a velocity above 0.
     * If there is none, it is the tick of the first note-on event of any velocity.
     * Only a note on that a part receives counts (Rx and RX PORT are followed), so a note on a part with Rx OFF doesn't.
     */
    public firstNoteOn = 0;

    /**
     * The MIDI key range used in the sequence,
     * represented by a minimum and maximum MIDI note numbers.
     */
    public keyRange: GenericRange = { min: 0, max: 127 };

    /**
     * The MIDI tick time of the last voice event (such as note-on, note-off, or control change) in the sequence.
     *
     * > **Note**
     * >
     * > To alter the end time,
     * > add a controller change (preferably an unused CC,
     * > like CC#50) at the time you want the file to end,
     * > then run {@link BasicMIDI.flush}
     */
    public lastVoiceEventTick = 0;

    /**
     * An array of channel offsets for each MIDI port, using the [SpessaSynth method](../../docs/extra/about-multi-port.md#spessasynth-implementation).
     * The index is the port number and the value is the channel offset of its device port (`devicePort * 16`).
     *
     * Every port the file names has an entry, the silent ones (without notes) included.
     * The other indexes below the highest named port are set to 0, and a port above it has no entry (`undefined`).
     * A silent port's offset can be at or above {@link midiChannelCount}, the song has no channels there.
     * Use {@link usedParts} for the parts that play.
     *
     * > **Note**
     * >
     * > This is computed when the file is parsed or flushed. Editing it does not add or remove ports!
     */
    public portChannelOffsetMap: number[] = [0];

    /**
     * The number of MIDI channels the file needs: 16 per device port, up to the highest device port where a part can
     * play. That is a port with notes, or a silent port with a part that Rx or RX PORT makes receive a channel with
     * notes (the order of the messages doesn't matter for this).
     *
     * > **Note**
     * >
     * > This is computed when the file is parsed or flushed.
     */
    public midiChannelCount = 16;

    /**
     * The loop points (in ticks) of the sequence, including both start and end points.
     *
     * If there's nothing detected, the loop will start from the first note on event and end will be the last voice message.
     * Current looping detection is: CC 2/4 (Touhou), CC 111 (RPG Maker), CC 116/117 and 118/119 (EMIDI/XMI)
     * and the "start", "loopStart" and "loopEnd" markers.
     */
    public loop: MIDILoop = { start: 0, end: 0, type: "hard" };

    /**
     * The file name of the MIDI sequence, if provided during parsing.
     */
    public fileName?: string;

    /**
     * The [MIDI file format.](https://www.music.mcgill.ca/~ich/classes/mumt306/StandardMIDIfileformat.html#BM2_2) Usually 0 or
     * 1, rarely 2, indicating the type of the MIDI file.
     *
     * > **Note**
     * >
     * > Format 2 tracks play one after another, and their ticks are stored that way:
     * > each track's ticks continue from the end of the track before it.
     */
    public format: MIDIFormat = 0;

    /**
     * The RMID (Resource-Interchangeable MIDI) info data, if the file is RMID formatted.
     * XMF metadata and converted tracker modules are stored here as well.
     * Otherwise, this object is empty.
     * Info type: Chunk data as a binary array.
     *
     * > **Note**
     * >
     * > Text chunks contain a terminal zero byte, please take that into account when feeding the data to a `TextDecoder`.
     * > {@link BasicMIDI.getRMIDInfo} takes care of this automatically.
     *
     * > **Tip**
     * >
     * > See [SF2 RMIDI Extension Specification](https://github.com/spessasus/sf2-rmidi-specification#readme) for more info.
     */
    public rmidiInfo: Partial<
        Record<keyof RMIDInfoData, Uint8Array<ArrayBuffer>>
    > = {};

    /**
     * RMIDI chunks that SpessaSynth does not recognize, kept so {@link BasicMIDI.writeRMIDI} can write them back.
     * Each entry is a complete RIFF chunk (FourCC, size, data and the pad byte).
     *
     * - `info` holds unknown chunks from the `INFO` list.
     * - `file` holds unknown chunks from the main `RIFF` chunk. They get written after the sound bank.
     *
     * > **Tip**
     * >
     * > See [SF2 RMIDI Extension Specification](https://github.com/spessasus/sf2-rmidi-specification#handling-differences) for more info.
     */
    public rmidiExtraChunks = {
        info: new Array<Uint8Array>(),
        file: new Array<Uint8Array>()
    };

    /**
     * The bank offset used for RMID files.
     * Only applies to RMID, for normal MIDIs it's set to 0.
     */
    public bankOffset = 0;

    /**
     * If the MIDI file is a Soft Karaoke file (.kar), this is set to true.
     * [More information about this format here.](https://www.mixagesoftware.com/en/midikit/help/HTML/karaoke_formats.html)
     */
    public isKaraokeFile = false;

    /**
     * Indicates if this file is a Multi-Port MIDI file (notes on more than one port).
     *
     * > **Note**
     * >
     * > A file that plays on one port can still use channels above 15:
     * > ports keep their position on the device, so a file on port 2 (counted from 1, port B) plays on channels 16-31.
     */
    public isMultiPort = false;

    /**
     * If the MIDI file is a DLS RMIDI file.
     *
     * > **Tip**
     * >
     * > See [SF2 RMIDI Extension Specification](https://github.com/spessasus/sf2-rmidi-specification#readme) for more info.
     */
    public isDLSRMIDI = false;

    /**
     * The embedded sound bank in the MIDI file, represented as the binary `ArrayBuffer`,
     * if available. It will be undefined for regular MIDI files.
     *
     * > **Warning**
     * >
     * > If the embedded sound bank is defined, {@link SpessaSynthSequencer} will automatically pass it to the synthesizer.
     * > If you want to avoid this behavior, make sure you set it to undefined before passing the BasicMIDI.
     */
    public embeddedSoundBank?: ArrayBuffer;
    /**
     * The parts that receive a note on (velocity above 0) from this file, numbered like the synthesizer's channels.
     * The file is followed like the synthesizer plays it, Rx and RX PORT included: a note counts for every part
     * that receives it at that moment, so several parts can be in the set for one channel (layering).
     * A part with Rx OFF or one that listens to another channel counts only for the notes it receives.
     * A file without Rx or RX PORT messages gives the channels the notes are sent on:
     * the port's channel offset plus the MIDI channel.
     * Tracks that switch ports count for every port they play on.
     * Computed when the file is parsed or flushed (and copied with the metadata),
     * so call {@link BasicMIDI.flush} after editing the tracks.
     */
    public usedParts = new Set<number>();
    /**
     * The device ports where the file sends a note on (velocity above 0), routed like the sequencer, sorted.
     * Rx and RX PORT don't change it, a port counts only when a note is sent on it.
     * Use it to know which outputs need notes.
     * Computed when the file is parsed or flushed (and copied with the metadata).
     */
    public playedDevicePorts = new Array<number>();
    /**
     * The MIDI ports the file names (with a port event, a track name or as the port of a track without one).
     * @internal
     */
    public namedPorts = new Set<number>([0]);
    /**
     * The raw, encoded MIDI name, represented as a Uint8Array.
     * Useful when the MIDI file uses a different code page.
     * Undefined if no MIDI name could be found.
     * @internal
     */
    public binaryName?: Uint8Array;

    /**
     * The encoding of the RMIDI info in file (for example `Shift_JIS` or `utf-8`), if specified.
     * Otherwise, undefined.
     */
    public get infoEncoding() {
        const encodingInfo = this.rmidiInfo.infoEncoding;
        if (!encodingInfo) {
            return undefined;
        }
        let lengthToRead = encodingInfo.byteLength;
        // Some files don't have a terminal zero
        if (encodingInfo[encodingInfo.byteLength - 1] === 0) {
            lengthToRead--;
        }
        return readBinaryString(encodingInfo, lengthToRead);
    }

    /**
     * Loads a MIDI file (SMF, RMIDI, XMF) from a given ArrayBuffer.
     * @param arrayBuffer The ArrayBuffer containing the binary file data.
     * @param fileName The _optional_ name of the file, will be used if the MIDI file does not have a name.
     *
     * @remarks
     * This function reads the MIDI file format, extracts the header and track chunks,
     * and populates the BasicMIDI instance with the parsed data.
     * It supports Standard MIDI Files (SMF), RIFF MIDI (RMIDI), and Extensible Music Format (XMF).
     * It also handles embedded soundbanks in RMIDI and XMF files.
     *
     * > **Tip**
     * >
     * > {@link SongLoader.fromArrayBuffer} reads the same files and tracker modules too.
     */
    public static fromArrayBuffer(
        arrayBuffer: ArrayBuffer,
        fileName = ""
    ): BasicMIDI {
        const mid = new BasicMIDI();
        const binaryData = new IndexedByteArray(arrayBuffer);
        const initialString = readBinaryString(binaryData, 4);
        switch (initialString) {
            case "RIFF": {
                // Possibly an RMID file (https://github.com/spessasus/sf2-rmidi-specification#readme)
                parseRMIDIInternal(mid, binaryData, fileName);
                break;
            }

            case "XMF_": {
                // Extensible Music Format
                loadXMF(mid, binaryData, fileName);
                break;
            }

            default: {
                // Assume Standard MIDI File
                parseSMFInternal(mid, binaryData, fileName);
                break;
            }
        }
        return mid;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Loads a MIDI file (SMF, RMIDI, XMF) from a given file.
     * @param file The file to load.
     */
    public static async fromFile(file: File) {
        // An alias for now...
        return this.fromArrayBuffer(await file.arrayBuffer(), file.name);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Copies a `BasicMIDI` instance, including track data.
     * @param mid The MIDI to copy.
     * @returns The copied MIDI.
     */
    public static copyFrom(mid: BasicMIDI) {
        const m = new BasicMIDI();
        m.copyFrom(mid);
        return m;
    }

    /**
     * Copies another instance into this `BasicMIDI` instance, including track data.
     * @param mid The MIDI to copy.
     */
    public copyFrom(mid: BasicMIDI) {
        this.copySongFrom(mid);
        this.embeddedSoundBank = mid.embeddedSoundBank?.slice(0); // Deep copy
    }

    /**
     * Copies everything but the embedded sound bank, which can be very large.
     * @param mid The MIDI to copy.
     */
    private copySongFrom(mid: BasicMIDI) {
        this.copyMetadataFrom(mid);
        this.tracks = mid.tracks.map((track) => MIDITrack.copyFrom(track)); // Deep copy of each track array

        // @ts-expect-error special case, otherwise readonly
        this.timeline = mid.timeline.map((t) => ({ ...t }));
        this.timelineVersion++;
    }

    /**
     * Converts MIDI ticks to time in seconds.
     * @param ticks The time in MIDI ticks.
     * @returns The returned value is the time in seconds from the start of the MIDI to the given tick.
     */
    public midiTicksToSeconds(ticks: number): number {
        ticks = Math.max(ticks, 0);
        if (this.tempoChanges.length === 0) {
            // One is added automatically, but the user may have tampered with it
            throw new Error(
                "There are no tempo changes in the sequence. At least one is needed."
            );
        }

        // Sanity check
        if (this.tempoChanges[this.tempoChanges.length - 1].ticks !== 0) {
            throw new Error(
                `The last tempo change is not at 0 ticks. Got ${this.tempoChanges[this.tempoChanges.length - 1].ticks} ticks.`
            );
        }

        // Tempo changes are reversed, so the first element is the last tempo change
        // And the last element is the first tempo change
        // (always at tick 0 and tempo 120)
        // Find the last tempo change that has occurred
        let tempoIndex = this.tempoChanges.findIndex((v) => v.ticks <= ticks);

        let totalSeconds = 0;
        while (tempoIndex < this.tempoChanges.length) {
            const tempo = this.tempoChanges[tempoIndex++];
            // Calculate the difference and tempo time
            const ticksSinceLastTempo = ticks - tempo.ticks;
            totalSeconds +=
                (ticksSinceLastTempo * 60) / (tempo.tempo * this.timeDivision);
            ticks = tempo.ticks;
        }
        return totalSeconds;
    }

    /**
     * Converts seconds to time in MIDI ticks.
     *
     * > **Note**
     * >
     * > The returned value will always be rounded to the nearest integer.
     *
     * @param seconds The time in seconds.
     * @returns The returned value is the time in MIDI ticks from the start of the MIDI to the given second.
     */
    public secondsToMIDITicks(seconds: number): number {
        seconds = Math.max(seconds, 0);
        if (seconds === 0) return 0;
        if (this.tempoChanges.length === 0) {
            // One is added automatically, but the user may have tampered with it
            throw new Error(
                "There are no tempo changes in the sequence. At least one is needed."
            );
        }

        // Sanity check
        if (this.tempoChanges[this.tempoChanges.length - 1].ticks !== 0) {
            throw new Error(
                `The last tempo change is not at 0 ticks. Got ${this.tempoChanges[this.tempoChanges.length - 1].ticks} ticks.`
            );
        }

        // Tempo changes are reversed, so the first element is the last tempo change
        // And the last element is the first tempo change
        // (always at tick 0 and tempo 120)

        let remainingSeconds = seconds;
        let totalTicks = 0;
        for (let i = this.tempoChanges.length - 1; i >= 0; i--) {
            const currentTempo = this.tempoChanges[i];
            const next: TempoChange | undefined = this.tempoChanges[i - 1];

            const ticksToNextTempo = next
                ? next.ticks - currentTempo.ticks
                : Infinity;

            const oneTickToSeconds =
                60 / (currentTempo.tempo * this.timeDivision);
            const secondsToNextTempo = ticksToNextTempo * oneTickToSeconds;

            // In this tempo change
            if (remainingSeconds <= secondsToNextTempo) {
                totalTicks += Math.round(remainingSeconds / oneTickToSeconds);
                return totalTicks;
            }

            // Not in this tempo change
            totalTicks += ticksToNextTempo;
            remainingSeconds -= secondsToNextTempo;
        }
        return totalTicks;
    }

    /**
     * Goes through the MIDI file and returns all used program numbers and MIDI key:velocity combinations for them,
     * for a given sound bank (used for capital tone fallback).
     * @param soundbank An instance of the parsed sound bank to "play" the MIDI with.
     *   Anything that implements the {@link BasicSoundBank.getPreset} method.
     *   This can be used to provide custom selectors and sound bank lists.
     *   A synthesizer's sound bank manager works too, with a bank offset of 0.
     * @param bankOffset The offset that the song adds to the banks of this sound bank, {@link bankOffset} by default.
     *   A sound bank manager has it in its banks already.
     * @returns The output data is a key-value pair: {@link MIDIPatchFull} -> `Map<midiNote, Set<velocity>>`.
     *   A GS user drum set is resolved to the presets and keys it plays, it never appears in the result itself.
     *
     * A note counts for every part that receives it (Rx and RX PORT are followed), like the synthesizer plays it.
     */
    public getUsedProgramsAndKeys<T extends MIDIPatchFull>(
        soundbank: CallableSoundBank<T>,
        bankOffset = this.bankOffset
    ): PresetsWithKeyCombinations<T> {
        return getUsedProgramsAndKeys(this, soundbank, bankOffset);
    }

    /**
     * Updates all parameters. Call this after editing the contents of {@link BasicMIDI.tracks} (the events).
     *
     * This updates parameters like `firstNoteOn`, `lastVoiceEventTick` or `loop`.
     *
     * > **Warning**
     * >
     * > Not calling `flush` after making any changes to the track may result in unexpected behavior.
     *
     * @param sortEvents if the events should be sorted by ticks. Recommended to be true.
     */
    public flush(sortEvents = true) {
        if (sortEvents) {
            for (const t of this.tracks) {
                // Sort the track by ticks
                t.events.sort((e1, e2) => e1.ticks - e2.ticks);
            }
        }
        parseTracks.call(this);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Calculates all note times in seconds.
     *
     * > **Note**
     * >
     * > MIDI ports are ignored, so the channels of every port are merged into the 16 channels.
     * > For example, channel 1 of port 2 is returned as channel 1.
     *
     * @param minDrumLength In seconds, represents the minimum allowed time for a drum note,
     *   since they sometimes have a length of 0.
     * @returns An array of 16 channels, each channel containing its notes,
     * with their key number, velocity, absolute start time and length in seconds.
     *
     * @example
     * ```ts
     * const data = [
     *     [{ midiNote: 60, velocity: 100, start: 0.5, length: 0.25 }], // channel 1
     *     // other 14 channels...
     *     [{ midiNote: 36, velocity: 96, start: 41.54, length: 0.1 }] // channel 16
     * ];
     * ```
     */
    public getNoteTimes(minDrumLength = 0): NoteTime[][] {
        return getNoteTimesInternal(this, minDrumLength);
    }

    /**
     * Exports the midi as a standard MIDI file.
     * @returns A binary representation of the Standard MIDI File.
     *
     * @example
     *
     * Below is a basic example of writing a modified MIDI file:
     *
     * ```ts
     * // Create your midi and synthesizer
     * const midi = BasicMIDI.fromArrayBuffer(yourBufferGoesHere);
     * const synth = new SpessaSynthProcessor(44100);
     *
     * // ...
     *
     * // Get the snapshot and apply it
     * const snapshot = synth.getSnapshot();
     * midi.modify([snapshotToModification(snapshot)]);
     *
     * // Write midi
     * const midiBinary = midi.writeMIDI();
     *
     * // Save the file
     * const blob = new Blob([midiBinary], { type: "audio/midi" });
     * const url = URL.createObjectURL(blob);
     * const a = document.createElement("a");
     * a.href = url;
     * a.download = midi.getName() + ".mid";
     * a.click();
     * ```
     */
    public writeMIDI(): ArrayBuffer {
        return writeMIDIInternal(this);
    }

    /**
     * Writes out an RMIDI file (MIDI + SF2 or DLS).
     * [See more info about this format](https://github.com/spessasus/sf2-rmidi-specification#readme).
     *
     * Note that this method modifies the MIDI file in-place.
     *
     *
     * The method is called on a `BasicMIDI` instance;
     * that instance is the MIDI file to embed.
     *
     * > **Warning**
     * >
     * > Do not call in audioWorkletGlobalScope as it uses TextDecoder and TextEncoder.
     * > Bank offset correction (on by default) needs `soundBank`. Without it, the correction is skipped with a warning.
     *
     * > **Tip**
     * >
     * > Use {@link BasicSoundBank.trim} to drastically reduce the file size.
     * > Consider also using compression (like shown in example) to save even more space.
     * > (using both of these methods, I managed to shrink a 1GB sound bank into a 5MB RMIDI!)
     *
     * @param soundBankBinary The binary sound bank (SF2 or DLS) to embed into the file.
     * @param configuration Extra options for writing the file.
     * @returns the binary file data.
     *
     *
     * @example
     *
     * Below is a simple example for exporting an RMIDI file
     *
     * ```html
     * <label for="soundfont_upload">Upload soundfont</label>
     * <input type="file" id="soundfont_upload" />
     * <label for="midi_upload">Upload MIDI</label>
     * <input type="file" id="midi_upload" />
     * <button id="export">Export</button>
     * ```
     *
     * > **Note**
     * >
     * > This example compresses the samples into an SF3 file. `encodeVorbis` stands for your own Ogg Vorbis encoder,
     * > see [Converting Between Formats](../../docs/extra/converting-between-formats.md).
     *
     * ```ts
     * const sfInput = document.getElementById("soundfont_upload");
     * const midiInput = document.getElementById("midi_upload");
     * document.getElementById("export").onclick = async () => {
     *     // get the files
     *     const soundBank = SoundBankLoader.fromArrayBuffer(
     *         await sfInput.files[0].arrayBuffer()
     *     );
     *     const midi = BasicMIDI.fromArrayBuffer(
     *         await midiInput.files[0].arrayBuffer()
     *     );
     *
     *     // trim the soundfont
     *     soundBank.trim(midi.getUsedProgramsAndKeys(soundBank));
     *     // compress the samples to save space, except the compressed ones (A-law too)
     *     for (const sample of soundBank.samples) {
     *         if (AudioFiles.isCompressed(sample.getRawData()) || sample.sampleRate === 0 || sample.sampleLength < 2) continue;
     *         try {
     *             // a copy, since a browser encoder may move the array to a worker
     *             sample.setRawData(await encodeVorbis(sample.getAudioData().slice(), sample.sampleRate), sample.sampleLength);
     *         } catch {
     *             // the sample can't be decoded or encoded, so it stays as it is
     *         }
     *     }
     *     const soundfontBinary = soundBank.writeSF3();
     *     // get the rmidi
     *     const rmidiBinary = midi.writeRMIDI(soundfontBinary, {
     *         soundBank,
     *         metadata: {
     *             name: "A cool song",
     *             artist: "John",
     *             creationDate: new Date(),
     *             album: "John's songs",
     *             genre: "Rock",
     *             comment: "My favorite!"
     *         }
     *     });
     *
     *     // save the file
     *     const blob = new Blob([rmidiBinary], { type: "audio/rmid" });
     *     const url = URL.createObjectURL(blob);
     *     const a = document.createElement("a");
     *     a.href = url;
     *     a.download = midi.getName() + ".rmi";
     *     a.click();
     * };
     * ```
     */
    public writeRMIDI(
        soundBankBinary: ArrayBuffer,
        configuration: Partial<RMIDIWriteOptions> = DEFAULT_RMIDI_WRITE_OPTIONS
    ): ArrayBuffer {
        // The writer changes the banks and the info of the song, so it gets a copy.
        // The file gets the new sound bank instead of the embedded one
        const song = new BasicMIDI();
        song.copySongFrom(this);
        return writeRMIDIInternal(
            song,
            soundBankBinary,
            fillWithDefaults(configuration, DEFAULT_RMIDI_WRITE_OPTIONS)
        );
    }

    /**
     * Allows easily modifying the sequence's programs and controllers.
     * This is a very sophisticated method that supports various MIDI systems
     * and inserts/deletes messages appropriately.
     *
     * This modifies the MIDI sequence _in-place_.
     *
     * Every modification has the tick it starts at, so the options can change in the middle of the song.
     * Use one at tick 0 to change the whole song. An option that a later modification leaves out stays as it is.
     *
     * A value replaces the file's messages for that option from its tick on. A later modification can replace the value,
     * but nothing gives the option back to the file.
     *
     * These options only work at tick 0, since they are decided once for the whole song:
     * - every `"clear"`, which removes the file's messages (an option that is cleared can get a value later)
     * - the relative `keyShift` and `fineTune` of a channel (`midiParams.keyShift` works at every tick)
     * - the whole semitones of a channel's `midiParams.fineTune`. Later it can go from 110 to 150 cents, but not from 50
     *   to 150. Use `midiParams.keyShift` for the semitones. With a relative `fineTune` on the channel, it needs a value
     *   or `"clear"` at tick 0 to change later
     * - `midiParams.rxChannel` of a channel
     * - `midiParams.system` and `fallbackReset`
     *
     * A channel modification is a change to that part. The editor follows Rx CHANNEL and RX PORT like the synthesizer,
     * so a part that receives another channel or port is edited as that part, and parts layered on one channel
     * keep their own locks, clears and key shifts.
     *
     * > **Warning**
     * >
     * > `keyShift` of a channel modification must be a whole number of semitones, the method throws otherwise.
     * > Some locks have no part message and can't be written for one part of a shared channel.
     * > The editor then writes them on the channel with a warning, or leaves them out when nothing can carry them.
     * > An edit that changes the port map (for example clearing a whole port) doesn't walk the file again with the new map.
     * > A change in the middle of the song goes on the track of the next event, which can be another track than the
     * > channel's own.
     *
     * @param modifications The modifications to apply, in any order. At one tick the later one in the list wins.
     * @throws Error if GM is requested as `midiParams.system` or `fallbackReset`.
     * The editor does not write for GM, which ignores bank selects and NRPN (GS and XG setups still work there).
     * Also if a `keyShift` is not a whole number, or if a controller the editor refuses to lock or clear is given (6, 38, 96-101, 120-127).
     * Also for a tick that isn't a whole number of 0 or more, and for an option after tick 0 that only works there.
     *
     * @example
     *
     * This locks the volume of the first channel for the whole song and makes it quieter from tick 9600 on
     *
     * ```ts
     * const volume = (value: number) => ({
     *     channels: new Map([
     *         [0, { controllers: new Map([[MIDIControllers.mainVolume, value]]) }]
     *     ])
     * });
     * midi.modify([
     *     { ticks: 0, change: volume(100) },
     *     { ticks: 9600, change: volume(50) }
     * ]);
     * ```
     */
    public modify(modifications: readonly MIDIModification[]) {
        const editor = new MIDIEditor(this, modifications);
        editor.apply();
    }

    // noinspection JSUnusedGlobalSymbols
    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the MIDI's decoded name.
     *
     * > **Warning**
     * >
     * > Do not call in audioWorkletGlobalScope as it uses TextDecoder.
     * > The RMIDI encoding overrides the provided encoding.
     *
     * @param encoding The encoding to use if the MIDI uses an extended code page.
     * @returns The name of the song or the file name if it's not specified. Empty otherwise.
     */
    public getName(encoding = "Shift_JIS") {
        const n = this.getRMIDInfo("name");
        if (n) {
            return n.trim();
        }
        let rawName = "";
        if (this.binaryName) {
            encoding = this.getRMIDInfo("midiEncoding") ?? encoding;
            try {
                const decoder = new TextDecoder(encoding);
                // Trim since "                                                                "
                // Is not a valid name
                // MIDI file with that name: th07_10.mid
                rawName = decoder.decode(this.binaryName).trim();
            } catch (error) {
                SpessaLog.warn(
                    `Failed to decode MIDI name: ${error as string}`
                );
            }
        }
        return rawName || this.fileName;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the decoded extra metadata as text and removes any unneeded characters (such as `@T` for karaoke files)
     *
     * > **Warning**
     * >
     * > Do not call in audioWorkletGlobalScope as it uses TextDecoder.
     * > The RMIDI encoding overrides the provided encoding.
     *
     * @param encoding The encoding to use if the MIDI uses an extended code page.
     * @returns An array of strings - each `extraMetadata` decoded and sanitized.
     */
    public getExtraMetadata(encoding = "Shift_JIS") {
        // Extra metadata comes from the MIDI events, not the INFO chunk
        encoding = this.getRMIDInfo("midiEncoding") ?? encoding;
        let decoder: TextDecoder;
        try {
            decoder = new TextDecoder(encoding);
        } catch (error) {
            SpessaLog.warn(
                `Failed to decode MIDI metadata: ${error as string}. Falling back to UTF-8.`
            );
            decoder = new TextDecoder();
        }
        return this.extraMetadata.map((d) => {
            const decoded = decoder.decode(d.data);
            return decoded.replaceAll(/@T|@A/g, "").trim();
        });
    }

    /**
     * Sets a given RMIDI info value.
     *
     * > **Note**
     * >
     * > This sets the Info encoding to `utf-8`.
     * > Text chunks that are already present get re-encoded from their old encoding (IENC) to UTF-8,
     * > so they stay readable. Without IENC, they are assumed to be UTF-8 already, like {@link BasicMIDI.getRMIDInfo} does.
     *
     * > **Warning**
     * >
     * > Do not call in audioWorkletGlobalScope as it uses TextDecoder and TextEncoder.
     *
     * @param infoType The type to set.
     * @param infoData The value to set it to.
     */
    public setRMIDInfo<K extends keyof RMIDInfoData>(
        infoType: K,
        infoData: RMIDInfoData[K]
    ) {
        // The old chunks would get labeled as UTF-8 too, so convert them first
        const oldEncoding = this.infoEncoding;
        if (
            oldEncoding !== undefined &&
            !/^utf-?8$/i.test(oldEncoding.trim())
        ) {
            try {
                const decoder = new TextDecoder(oldEncoding.trim());
                const encoder = new TextEncoder();
                for (const key of Object.keys(
                    this.rmidiInfo
                ) as (keyof RMIDInfoData)[]) {
                    // Not text, or ASCII only
                    if (
                        key === "picture" ||
                        key === "creationDate" ||
                        key === "infoEncoding"
                    ) {
                        continue;
                    }
                    const data = this.rmidiInfo[key];
                    if (!data) continue;
                    // Drop the terminal zero, it is added back below
                    const text = decoder.decode(
                        data[data.length - 1] === 0
                            ? data.subarray(0, -1)
                            : data
                    );
                    this.rmidiInfo[key] = new Uint8Array([
                        ...encoder.encode(text),
                        0
                    ]);
                }
            } catch (error) {
                SpessaLog.warn(
                    `Failed to re-encode the RMIDI info from ${oldEncoding}: ${error as string}`
                );
            }
        }
        this.rmidiInfo.infoEncoding = getStringBytes("utf-8", true);
        if (infoType === "picture") {
            // TS2339: Property buffer does not exist on type string | ArrayBuffer | Date
            // Property buffer does not exist on type string
            this.rmidiInfo.picture = new Uint8Array(infoData as ArrayBuffer);
        } else if (infoType === "creationDate") {
            this.rmidiInfo.creationDate = getStringBytes(
                toISODateString(infoData as Date),
                true
            );
        } else {
            const encoded = new TextEncoder().encode(infoData as string);
            // Add zero byte
            this.rmidiInfo[infoType] = new Uint8Array([...encoded, 0]);
        }
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets a given chunk from the RMIDI information.
     *
     * > **Warning**
     * >
     * > Do not call in audioWorkletGlobalScope as it uses TextDecoder.
     *
     * @param infoType The metadata type.
     * @returns `string`, `Date`, `ArrayBuffer` or undefined if the info is not set (or the creation date cannot be parsed).
     */
    public getRMIDInfo<K extends keyof RMIDInfoData>(
        infoType: K
    ): RMIDInfoData[K] | undefined {
        if (this.rmidiInfo[infoType] === undefined) {
            return undefined;
        }

        if (infoType === "picture") {
            return this.rmidiInfo[infoType].buffer as RMIDInfoData[K];
        }
        if (infoType === "creationDate") {
            return parseDateString(
                readBinaryString(this.rmidiInfo[infoType])
            ) as RMIDInfoData[K] | undefined;
        }

        const encoding = this.infoEncoding ?? "UTF-8";
        try {
            const decoder = new TextDecoder(encoding);
            let infoBuffer = this.rmidiInfo[infoType];
            if (infoBuffer[infoBuffer.length - 1] === 0) {
                // Do not decode the terminal byte
                infoBuffer = infoBuffer.slice(0, -1);
            }
            return decoder.decode(infoBuffer).trim() as RMIDInfoData[K];
        } catch (error) {
            SpessaLog.warn(
                `Failed to decode ${infoType} name: ${error as string}`
            );
            return undefined;
        }
    }

    /**
     * The channel offset of a MIDI port's device port.
     * @param port The MIDI port.
     * @returns The offset of any port the file names, undefined only for a port the file never names.
     * @internal
     */
    public getPortOffset(port: number) {
        return this.namedPorts.has(port)
            ? (this.portChannelOffsetMap[port] ?? 0)
            : undefined;
    }

    /**
     * Iterates over the MIDI file, ordered by the time the events happen.
     *
     * > **Tip**
     * >
     * > Consider iterating over the {@link BasicMIDI.timeline} property
     * > if you are not editing the MIDI file in your loop.
     * > It is usually a faster solution and allows custom loops.
     *
     * If the track data is being edited, remember to call {@link BasicMIDI.flush} after editing!
     *
     * @param callback The callback function to process each event.
     */
    public iterate(
        callback: (
            event: MIDIMessage,
            trackNumber: number,
            eventIndexes: number[]
        ) => unknown
    ) {
        /**
         * Indexes for tracks
         */
        const eventIndexes = new Array<number>(this.tracks.length).fill(0);
        while (true) {
            let trackNum = 0;
            let ticks = Infinity;
            for (let i = 0; i < this.tracks.length; i++) {
                const track = this.tracks[i].events;
                if (
                    eventIndexes[i] >= track.length ||
                    !(track[eventIndexes[i]].ticks < ticks)
                ) {
                    continue;
                }

                trackNum = i;
                ticks = track[eventIndexes[i]].ticks;
            }

            // Every track is at its end
            if (ticks === Infinity) return;

            const track = this.tracks[trackNum].events;
            const idx = eventIndexes[trackNum];
            callback(track[idx], trackNum, eventIndexes);
            eventIndexes[trackNum]++;
        }
    }

    /**
     * INTERNAL USE ONLY!
     */
    protected copyMetadataFrom(mid: BasicMIDI) {
        // Properties can be assigned
        this.fileName = mid.fileName;
        this.timeDivision = mid.timeDivision;
        this.duration = mid.duration;
        this.firstNoteOn = mid.firstNoteOn;
        this.lastVoiceEventTick = mid.lastVoiceEventTick;
        this.format = mid.format;
        this.bankOffset = mid.bankOffset;
        this.isKaraokeFile = mid.isKaraokeFile;
        this.isMultiPort = mid.isMultiPort;
        this.isDLSRMIDI = mid.isDLSRMIDI;

        // Copying arrays
        this.tempoChanges = [...mid.tempoChanges];
        this.extraMetadata = mid.extraMetadata.map(
            (m) =>
                new MIDIMessage(
                    m.ticks,
                    m.statusByte,
                    new IndexedByteArray(m.data)
                )
        );
        this.lyrics = mid.lyrics.map(
            (arr) =>
                new MIDIMessage(
                    arr.ticks,
                    arr.statusByte,
                    new IndexedByteArray(arr.data)
                )
        );
        this.portChannelOffsetMap = [...mid.portChannelOffsetMap];
        this.namedPorts = new Set(mid.namedPorts);
        this.midiChannelCount = mid.midiChannelCount;
        this.usedParts = new Set(mid.usedParts);
        this.playedDevicePorts = [...mid.playedDevicePorts];
        this.binaryName = mid.binaryName?.slice();

        // Copying objects
        this.loop = { ...mid.loop };
        this.keyRange = { ...mid.keyRange };
        this.rmidiInfo = {};
        for (const v of Object.entries(mid.rmidiInfo)) {
            const key = v[0];
            const value = v[1];
            this.rmidiInfo[key as keyof RMIDInfoData] = new Uint8Array(value);
        }
        this.rmidiExtraChunks = {
            info: mid.rmidiExtraChunks.info.map((c) => c.slice()),
            file: mid.rmidiExtraChunks.file.map((c) => c.slice())
        };
    }
}
