import type { MIDIPatchFull } from "../soundbank/basic_soundbank/midi_patch";
import { isNoteOn } from "./midi_message";
import type {
    GenericRange,
    PresetsWithKeyCombinations
} from "../soundbank/types";
import type { SynthesizerSnapshot } from "../synthesizer/audio_engine/synthesizer_snapshot";
import type { SpessaSynthProcessor } from "../synthesizer/processor";
import { readBigEndian } from "../utils/byte_functions/big_endian";
import {
    getStringBytes,
    readBinaryString
} from "../utils/byte_functions/string";
import { parseDateString, toISODateString } from "../utils/date";
import { fillWithDefaults } from "../utils/fill_with_defaults";
import { IndexedByteArray } from "../utils/indexed_array";
import { SpessaLog } from "../utils/loggin";
import { ConsoleColors, formatTime } from "../utils/other";
import { MIDIControllers, MIDIMessageTypes } from "./enums";
import { MIDIMessage } from "./midi_message";
import { PortTracker } from "./midi_tools/port_tracker";
import { applySnapshotInternal } from "./midi_tools/apply_snapshot";
import { getNoteTimesInternal } from "./midi_tools/get_note_times";
import { MIDIEditor } from "./midi_tools/midi_editor/midi_editor";
import type { ModifyMIDIOptions } from "./midi_tools/midi_editor/types";
import { getUsedProgramsAndKeys } from "./midi_tools/used_programs_and_keys";
import { MIDITrack } from "./midi_track";
import { parseSMFInternal } from "./read/midi";
import { parseRMIDIInternal } from "./read/rmidi";
import { loadXMF } from "./read/xmf";
import { loadTrackerModule } from "./read/tracker/load_tracker_module";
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
     * The MIDI tick time of the first note-on event in the MIDI sequence.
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
     * The index is the port number and the value is the channel offset.
     *
     * Only the ports that play notes have channels, the other indexes are set to 0,
     * and a port above the highest one with notes has no entry, so `portChannelOffsetMap[track.port]` can be `undefined`
     * (a track can start on a port without notes). Use {@link usedChannels} for the channels that play.
     *
     * > **Note**
     * >
     * > This is computed when the file is parsed or flushed. Editing it does not add or remove ports!
     */
    public portChannelOffsetMap: number[] = [0];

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
     * The synthesizer channels this file plays notes on, with the MIDI ports applied
     * (the port's channel offset plus the MIDI channel, routed like the sequencer does).
     * Tracks that switch ports count for every port they play on.
     * Computed when the file is parsed or flushed (and copied with the metadata),
     * so call {@link BasicMIDI.flush} after editing the tracks.
     */
    public usedChannels = new Set<number>();
    /**
     * The MIDI ports that play notes. Only these have channels.
     */
    protected notePorts = new Set<number>([0]);
    /**
     * The raw, encoded MIDI name, represented as a Uint8Array.
     * Useful when the MIDI file uses a different code page.
     * Undefined if no MIDI name could be found.
     */
    protected binaryName?: Uint8Array;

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
     * Loads a MIDI file (SMF, RMIDI, XMF, Tracker Modules) from a given ArrayBuffer.
     * @param arrayBuffer The ArrayBuffer containing the binary file data.
     * @param fileName The _optional_ name of the file, will be used if the MIDI file does not have a name.
     *
     * @remarks
     * This function reads the MIDI file format, extracts the header and track chunks,
     * and populates the BasicMIDI instance with the parsed data.
     * It supports Standard MIDI Files (SMF), RIFF MIDI (RMIDI), and Extensible Music Format (XMF).
     * It also handles embedded soundbanks in RMIDI and XMF files.
     * Tracker modules are converted into MIDI with an embedded sound bank.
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
                if (
                    initialString !== "MThd" &&
                    loadTrackerModule(mid, binaryData, fileName)
                ) {
                    break;
                }
                // Assume Standard MIDI File
                parseSMFInternal(mid, binaryData, fileName);
                break;
            }
        }
        return mid;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Loads a MIDI file (SMF, RMIDI, XMF, Tracker Modules) from a given file.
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
        this.copyMetadataFrom(mid);

        this.embeddedSoundBank = mid.embeddedSoundBank?.slice(0); // Deep copy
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
     * @returns The output data is a key-value pair: {@link MIDIPatchFull} -> `Map<midiNote, Set<velocity>>`
     */
    public getUsedProgramsAndKeys<T extends MIDIPatchFull>(
        soundbank: CallableSoundBank<T>
    ): PresetsWithKeyCombinations<T> {
        return getUsedProgramsAndKeys(this, soundbank);
    }

    /**
     * Preloads all voices for this sequence in a given {@link SpessaSynthProcessor}.
     * This caches all the needed voices for playing back this sequence, resulting in a smooth playback.
     * The sequencer calls this function by default when loading the songs. (it can be disabled: {@link SpessaSynthSequencer.preload}).
     * @param synth The synthesizer to preload.
     */
    public preloadSynth(synth: SpessaSynthProcessor) {
        SpessaLog.groupCollapsed(`%cPreloading samples...`, ConsoleColors.info);
        // Smart preloading: load only samples used in the midi!
        const used = this.getUsedProgramsAndKeys(synth.soundBankManager);
        for (const [preset, keys] of used) {
            SpessaLog.info(
                `%cPreloading used samples on %c${preset.name}%c...`,
                ConsoleColors.info,
                ConsoleColors.recognized,
                ConsoleColors.info
            );
            for (const [midiNote, velocities] of keys) {
                for (const velocity of velocities) {
                    synth.getVoicesForPreset(preset, midiNote, velocity);
                }
            }
        }
        SpessaLog.groupEnd();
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
        this.parseInternal();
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
     * midi.applySnapshot(snapshot);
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
     * > This example uses soundfont3 compression.
     * > Make sure you've read {@link SampleEncodingFunction}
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
     *     // write out with compression to save space
     *     await soundBank.setSampleFormat({
     *         format: "compressed",
     *         compressionFunction: SampleEncodingFunction // Remember to get your compression function
     *     });
     *     const soundfontBinary = soundBank.writeSF2();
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
        return writeRMIDIInternal(
            this,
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
     * @param opts The modifications to apply.
     * @throws Error if GM is requested as `midiParams.system` or `fallbackReset`.
     * The editor does not write for GM, which ignores bank selects and the GS and XG setups.
     */
    public modify(opts: Partial<ModifyMIDIOptions>) {
        const editor = new MIDIEditor(this, opts);
        editor.apply();
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Applies a {@link SynthesizerSnapshot} to the sequence _in place_.
     * This means changing the programs and controllers if they are locked.
     *
     * For example, if channel 1 has locked preset on `Drawbar Organ`,
     * this will remove all program changes for channel 1 and add one before the channel's first note on
     * (and again after every system reset) to change the program to
     * `Drawbar organ` (using bank MSB/LSB and program change).
     * Muted channels are removed from the sequence.
     *
     * > **Warning**
     * >
     * > `fineTune` parameter will be truncated to range -100 to 99 cents.
     * > Overflow will be applied to the `keyShift` parameter.
     *
     * > **Note**
     * >
     * > System Parameters `fineTune` and `keyShift` are passed to the relative tuning parameters of the channels.
     * > MIDI Parameters are passed directly.
     * > Only locked MIDI parameters and controllers are applied.
     *
     * @param snapshot the snapshot to apply.
     */
    public applySnapshot(snapshot: SynthesizerSnapshot) {
        applySnapshotInternal(this, snapshot);
    }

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
     * The channel offset of a MIDI port, or undefined if nothing plays on that port.
     * Messages for a port without notes are dropped.
     * @param port The MIDI port.
     * @internal
     */
    public getPortOffset(port: number) {
        return this.notePorts.has(port)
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
        let remainingTracks = this.tracks.length;
        while (remainingTracks > 0) {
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

            const track = this.tracks[trackNum].events;
            if (eventIndexes[trackNum] >= track.length) {
                remainingTracks--;
                continue;
            }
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
        this.notePorts = new Set(mid.notePorts);
        this.usedChannels = new Set(mid.usedChannels);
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

    /**
     * Parses internal MIDI values
     */
    protected parseInternal() {
        SpessaLog.group("%cInterpreting MIDI events...", ConsoleColors.info);
        /**
         * For karaoke files, text events starting with @T are considered titles,
         * usually the first one is the title, and the latter is things such as "sequenced by" etc.
         */
        let karaokeHasTitle = false;

        // Reset values
        // https://github.com/spessasus/spessasynth_core/issues/20
        this.tempoChanges = [{ ticks: 0, tempo: 120 }];
        this.extraMetadata = [];
        this.lyrics = [];
        this.firstNoteOn = 0;
        this.keyRange = { max: 0, min: 127 };
        this.lastVoiceEventTick = 0;
        this.portChannelOffsetMap = [0];
        this.notePorts = new Set([0]);
        this.usedChannels = new Set();
        this.loop = { start: 0, end: 0, type: "hard" };
        // Do not reset RMIDI info (parsed in MIDI loader)
        // Do not reset bank offset (parsed in MIDI loader)
        this.isKaraokeFile = false;
        this.isMultiPort = false;

        let nameDetected = false;
        if (this.rmidiInfo.name !== undefined) {
            // Name is already provided in RMIDInfo
            nameDetected = true;
        }

        // Loop tracking
        let loopStart = null;
        let loopEnd = null;
        let loopType = "hard" as "hard" | "soft";

        for (
            let trackIndex = 0;
            trackIndex < this.tracks.length;
            trackIndex++
        ) {
            const track = this.tracks[trackIndex];
            const usedChannels = new Set<number>();
            let trackHasVoiceMessages = false;

            for (let i = 0; i < track.events.length; i++) {
                const e = track.events[i];
                // Check if it's a voice message
                if (e.statusByte >= 0x80 && e.statusByte < 0xf0) {
                    trackHasVoiceMessages = true;
                    // Last voice event tick
                    if (e.ticks > this.lastVoiceEventTick) {
                        this.lastVoiceEventTick = e.ticks;
                    }

                    // Interpret the voice message
                    switch (e.statusByte & 0xf0) {
                        // Cc change: loop points
                        case MIDIMessageTypes.controllerChange: {
                            switch (e.data[0]) {
                                // Touhou
                                case MIDIControllers.breathController: {
                                    // For Touhou, the data value must be 0.
                                    if (e.data[1] === 0) loopStart = e.ticks;
                                    break;
                                }
                                // RPG Maker
                                case MIDIControllers.undefinedCC111: {
                                    // The data value must be 0 here too.
                                    if (e.data[1] !== 0) break;
                                    loopStart = e.ticks;
                                    // RPG Maker players seek straight back to the marker.
                                    // Nothing is reset or replayed (see EasyRPG Player and mkxp-z)
                                    loopType = "soft";
                                    break;
                                }
                                // EMIDI/XMI
                                case MIDIControllers.undefinedCC116:
                                // EMIDI global loop
                                case MIDIControllers.undefinedCC118: {
                                    loopStart = e.ticks;
                                    break;
                                }

                                // Touhou
                                case MIDIControllers.footController: {
                                    // For Touhou loops, the data value must be 0.
                                    // Otherwise, it is a regular foot controller.
                                    if (e.data[1] !== 0) break;
                                    if (loopEnd === null) {
                                        loopType = "soft";
                                        loopEnd = e.ticks;
                                    } else {
                                        // This controller has occurred more than once.
                                        // This means that it doesn't indicate the loop
                                        loopEnd = 0;
                                        loopType = "hard";
                                    }
                                    break;
                                }

                                // EMIDI/XMI
                                case MIDIControllers.undefinedCC117:
                                // EMIDI global loop
                                case MIDIControllers.undefinedCC119: {
                                    // A repeated loop end does not indicate the loop
                                    loopEnd = loopEnd === null ? e.ticks : 0;
                                    loopType = "hard";
                                    break;
                                }

                                case MIDIControllers.bankSelect: {
                                    // Check RMID
                                    if (
                                        this.isDLSRMIDI &&
                                        e.data[1] !== 0 &&
                                        e.data[1] !== 127
                                    ) {
                                        SpessaLog.info(
                                            "%cDLS RMIDI with offset 1 detected!",
                                            ConsoleColors.recognized
                                        );
                                        this.bankOffset = 1;
                                    }
                                }
                            }
                            break;
                        }

                        // Note on: used notes tracking and key range
                        case MIDIMessageTypes.noteOn: {
                            usedChannels.add(e.statusByte & 0x0f);
                            const note = e.data[0];
                            this.keyRange.min = Math.min(
                                this.keyRange.min,
                                note
                            );
                            this.keyRange.max = Math.max(
                                this.keyRange.max,
                                note
                            );
                            break;
                        }
                    }
                }
                const eventText = readBinaryString(e.data);
                // Interpret the message
                switch (e.statusByte) {
                    case MIDIMessageTypes.endOfTrack: {
                        if (i !== track.events.length - 1) {
                            track.deleteEvent(i);
                            i--;
                            SpessaLog.warn("Unexpected EndOfTrack. Removing!");
                        }
                        break;
                    }

                    case MIDIMessageTypes.setTempo: {
                        // Add the tempo change
                        this.tempoChanges.push({
                            ticks: e.ticks,
                            tempo: 60_000_000 / readBigEndian(e.data, 3)
                        });
                        break;
                    }

                    case MIDIMessageTypes.marker: {
                        // Check for loop markers
                        {
                            const text = eventText.trim().toLowerCase();
                            switch (text) {
                                default: {
                                    break;
                                }

                                case "start":
                                case "loopstart": {
                                    loopStart = e.ticks;
                                    break;
                                }

                                case "loopend": {
                                    loopEnd = e.ticks;
                                }
                            }
                        }
                        break;
                    }

                    case MIDIMessageTypes.copyright: {
                        this.extraMetadata.push(e);
                        break;
                    }

                    case MIDIMessageTypes.lyric: {
                        // Note here: .kar files sometimes just use...
                        // Lyrics instead of text because why not (of course)
                        // Perform the same check for @KMIDI KARAOKE FILE
                        if (
                            eventText
                                .trimStart()
                                .startsWith("@KMIDI KARAOKE FILE")
                        ) {
                            this.isKaraokeFile = true;
                            SpessaLog.info(
                                "%cKaraoke MIDI detected!",
                                ConsoleColors.recognized
                            );
                        }

                        if (this.isKaraokeFile) {
                            // Replace the type of the message with text
                            e.statusByte = MIDIMessageTypes.text;
                        } else {
                            // Add lyrics like a regular midi file
                            this.lyrics.push(e);
                        }
                    }

                    // Kar: treat the same as text
                    // Fallthrough
                    case MIDIMessageTypes.text: {
                        // Possibly Soft Karaoke MIDI file
                        // It has a text event at the start of the file
                        // "@KMIDI KARAOKE FILE"
                        const checkedText = eventText.trim();
                        if (checkedText.startsWith("@KMIDI KARAOKE FILE")) {
                            this.isKaraokeFile = true;

                            SpessaLog.info(
                                "%cKaraoke MIDI detected!",
                                ConsoleColors.recognized
                            );
                        } else if (this.isKaraokeFile) {
                            // Check for @T (title)
                            // Or @A because it is a title too sometimes?
                            // IDK it's strange
                            if (
                                checkedText.startsWith("@T") ||
                                checkedText.startsWith("@A")
                            ) {
                                if (karaokeHasTitle) {
                                    // Append to metadata
                                    this.extraMetadata.push(e);
                                } else {
                                    this.binaryName = e.data.slice(2);
                                    karaokeHasTitle = true;
                                    nameDetected = true;
                                }
                            } else if (
                                !checkedText.startsWith("@") &&
                                e.data.length > 0
                            ) {
                                // Non @: the lyrics. An empty text event (the writer splits long gaps with them) isn't one
                                this.lyrics.push(e);
                            }
                        }
                        break;
                    }
                }
            }
            // Add used channels
            track.channels = usedChannels;

            // Track name
            track.name = "";
            const trackName = track.events.find(
                (e) => e.statusByte === MIDIMessageTypes.trackName
            );
            if (!trackName) {
                continue;
            }

            track.name = readBinaryString(trackName.data);
            // If the track has no voice messages, its "track name" event (if it has any)
            // Is some metadata.
            // Add it to copyright
            // Don't add the first track's name as it's not metadata, it's the name!
            if (
                trackIndex > 0 &&
                !trackHasVoiceMessages &&
                !track.name.toLowerCase().includes("setup")
            ) {
                this.extraMetadata.push(trackName);
            }
        }

        // Reverse the tempo changes, then sort them descending by ticks
        // Tracks are parsed one after another, so the changes may not be in order
        // See https://github.com/spessasus/spessasynth_core/issues/142
        this.tempoChanges.reverse();
        this.tempoChanges.sort((a, b) => b.ticks - a.ticks);

        SpessaLog.info(
            `%cCorrecting loops, ports and detecting notes...`,
            ConsoleColors.info
        );

        const firstNoteOns = [];
        for (const t of this.tracks) {
            const firstNoteOn = t.events.find(
                (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn
            );
            if (firstNoteOn) {
                firstNoteOns.push(firstNoteOn.ticks);
            }
        }
        this.firstNoteOn =
            firstNoteOns.length > 0 ? Math.min(...firstNoteOns) : 0;
        // No note-ons: the key range is not inverted
        if (this.keyRange.min > this.keyRange.max) {
            this.keyRange = { min: 0, max: 127 };
        }

        SpessaLog.info(
            `%cFirst note-on detected at: %c${this.firstNoteOn}%c ticks!`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
        // Loop detection
        loopStart ??= this.firstNoteOn;

        if (loopEnd === null || loopEnd === 0) {
            loopEnd = this.lastVoiceEventTick;
        }

        this.loop = { start: loopStart, end: loopEnd, type: loopType };

        // Loop fix:
        // Rarely loopEnd is declared via meta, just after the last voice event, treat the loop event as voice
        // Testcase: 7. Bad Apple!! (icebhm23230 - XG).mid
        this.lastVoiceEventTick = Math.max(
            this.lastVoiceEventTick,
            this.loop.end
        );

        SpessaLog.info(
            `%cLoop points: start: %c${this.loop.start}%c end: %c${this.loop.end}`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );

        // MIDI name
        if (!nameDetected && this.tracks.length > 0) {
            if (this.tracks.length > 1) {
                // If more than 1 track and the first track has no notes,
                // Just find the first trackName in the first track.
                if (
                    !this.tracks[0].events.some(
                        (message) =>
                            message.statusByte >= MIDIMessageTypes.noteOn &&
                            message.statusByte < MIDIMessageTypes.polyPressure
                    )
                ) {
                    const name = this.tracks[0].events.find(
                        (message) =>
                            message.statusByte === MIDIMessageTypes.trackName
                    );
                    if (name) {
                        this.binaryName = name.data;
                    }
                }
            } else {
                // If only 1 track, find the first "track name" event
                const name = this.tracks[0].events.find(
                    (message) =>
                        message.statusByte === MIDIMessageTypes.trackName
                );
                if (name) {
                    this.binaryName = name.data;
                }
            }
        }
        // Remove empty strings
        this.extraMetadata = this.extraMetadata.filter(
            (c) => c.data.length > 0
        );

        // Sort lyrics (https://github.com/spessasus/spessasynth_core/issues/10)
        this.lyrics.sort((a, b) => a.ticks - b.ticks);

        // If the first event is not at 0 ticks, add a track name
        // https://github.com/spessasus/SpessaSynth/issues/145
        if (
            this.tracks.length > 0 &&
            this.tracks.every((t) => t.events[0]?.ticks !== 0)
        ) {
            this.tracks[0].addEvents(
                0,
                new MIDIMessage(
                    0,
                    MIDIMessageTypes.trackName,
                    this.binaryName?.slice() ?? new IndexedByteArray(0)
                )
            );
        }
        this.duration = this.midiTicksToSeconds(this.lastVoiceEventTick);

        // Get sorted events
        this.timelineVersion++;
        (this.timeline as TimelineEvent[]).length = 0;
        this.iterate((_, tr, eventIndexes) => {
            // Hack to write into the readonly array (we can write to it)
            (this.timeline as TimelineEvent[]).push(
                Object.freeze({ ev: eventIndexes[tr], tr })
            );
        });

        // After the timeline, the port detection walks it
        this.determinePorts();

        // Invalidate raw name if empty
        if (this.binaryName?.length === 0) {
            this.binaryName = undefined;
        }

        SpessaLog.info(
            `%cMIDI file parsed. Total tick time: %c${this.lastVoiceEventTick}%c, total seconds time: %c${formatTime(Math.ceil(this.duration)).time}`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        SpessaLog.groupEnd();
    }

    /**
     * Finds each track's starting MIDI port, the channel offsets of the ports that play notes,
     * and if the file is multi-port.
     */
    private determinePorts() {
        // Determine ports
        // Every track starts on its first MIDI Port event, tracks without notes too.
        // Testcase: ABBA_-_The_Winner_Takes_It_All.mid (MuseScore writes the port event
        // After the channel setup it applies to, and puts setups for other ports on tracks without notes)
        for (const track of this.tracks) {
            track.port =
                track.events.find((e) => PortTracker.isPortEvent(e))?.data[0] ??
                -1;
        }
        // Note:
        // A track without notes that names a port where nothing plays (no note track uses it)
        // Has its voice messages and part SysEx dropped, even when it holds a setup meant for another port.
        //
        // (Testcase: Cueshe - Bakit 1.mid sends device NRPNs on ports 12 and 13), and before, it corrupted port A.
        // The one file that lost setup this way had it for an external guitar synth (Testcase: buildabridge.mid).
        //
        // When a note track has no port event: it goes to the lowest port that plays notes,
        // Not to the port a setup-only track names (the old code did the same, it gave such tracks no port at all).
        // Only ports that play notes get channels. A port a track switches to without playing a note there gets nothing
        // (a stray port event at the end)
        // The ports each track plays notes on
        const playedPorts = this.tracks.map((track) => {
            const played = new Set<number>();
            PortTracker.walkTrack(track, (e, port) => {
                if (port !== -1 && isNoteOn(e)) played.add(port);
                return false;
            });
            return played;
        });
        const playingPorts = new Set(playedPorts.flatMap((p) => [...p]));
        // The ports map to the device's ports A, B, C... from the set of ports, never the track order,
        // So reordering tracks doesn't renumber the channels (a track on a new port can).
        // The ports keep their position on a 4 port device (A to D), where XG part numbers and GS block addresses
        // Expect them: with port 0 among them, ports 0 to 3 are A to D (a file on A and C keeps C),
        // Otherwise ports 1 to 4 are A to D (numbered from 1). Higher ports follow the highest of them in order,
        // Part SysEx can't reach them, so packing them changes no addressing.
        // A set with no port up to 4 (an output number like 9 or 15) is packed from A.
        // Only notes on port 0 count as numbering from 0: a port 0 that only holds the setup or the tempo
        // Also appears in files that play everything on port 1, which would leave block A empty.
        // A file numbered from 0 that leaves port A silent can't be told apart from one numbered from 1
        const sortedPorts = [...playingPorts];
        sortedPorts.sort((a, b) => a - b);
        const lowest = sortedPorts[0] ?? 0;
        const firstPort = lowest === 0 ? 0 : lowest <= 4 ? 1 : -1;
        this.portChannelOffsetMap = [];
        let nextPort = 0;
        for (const port of sortedPorts) {
            const devicePort =
                firstPort !== -1 && port - firstPort <= 3
                    ? port - firstPort
                    : nextPort;
            this.portChannelOffsetMap[port] = devicePort * 16;
            nextPort = devicePort + 1;
        }

        // Attempt to determine ports from track names:
        // A<num> or PartA<num>
        // B<num> or PartB<num>
        // C<num> or PartC<num>
        // D<num> or PartD<num>
        // Testcase: Y4002_01.MID
        if (playingPorts.size === 0) {
            for (const track of this.tracks) {
                const n = track.name;
                let port: number;
                if (n.includes("PartA") || /^A\d/.test(n)) port = 0;
                else if (n.includes("PartB") || /^B\d/.test(n)) port = 1;
                else if (n.includes("PartC") || /^C\d/.test(n)) port = 2;
                else if (n.includes("PartD") || /^D\d/.test(n)) port = 3;
                else continue;
                track.port = port;
                // Only tracks with notes give the port its channels
                if (!track.events.some((e) => isNoteOn(e))) continue;
                this.portChannelOffsetMap[port] = port * 16;
                playingPorts.add(port);
            }
        }

        // Fix empty port channel offsets (do a copy to turn empty slots into undefined so the map goes over them)
        this.portChannelOffsetMap = [...this.portChannelOffsetMap].map(
            (o = 0) => o
        );

        // Fix midi ports:
        // MIDI tracks without ports will have a value of -1
        // If all ports have a value of -1, set it to 0,
        // Otherwise take the first midi port and replace all -1 with it,
        // Why would we do this?
        // Some midis (for some reason) specify all channels to port 1 or else,
        // But leave the conductor track with no port pref.
        // This makes spessasynth reserve the first 16 channels for the conductor track
        // (which doesn't play anything!) and use the additional 16 for the actual ports.
        //
        // Only ports with notes count, a track without notes may name a port nothing plays on.
        // Port numbers only route when a track with notes names a port
        const notePortsDeclared = playingPorts.size > 0;
        // Note:
        // Tracks without notes and without a port event use this port too,
        // So their controllers and program changes apply there.
        // Checked on about 68,000 MIDI files: 9 multi-port files have such tracks, their setups only reach channels
        // That do not play, while note-less setup tracks with a port event (MuseScore) need theirs applied.
        // The lowest port that got channels (a starting port the track switched away from before its notes did not)
        let defaultPort = Infinity;
        for (const port of playingPorts) {
            if (defaultPort > port) defaultPort = port;
        }
        if (defaultPort === Infinity) {
            defaultPort = 0;
        }
        for (const track of this.tracks) {
            if (track.port === -1 || track.port === undefined) {
                track.port = defaultPort;
            }
        }

        // The ports that play notes, the rest get no channels
        this.notePorts = playingPorts;
        // No track with notes names a port (or there are no notes): the port numbers say nothing about routing,
        // So every port uses the first 16 channels like before (a setup track naming port 1 still reaches the notes)
        if (!notePortsDeclared) {
            for (const track of this.tracks) {
                for (const e of track.events) {
                    if (PortTracker.isPortEvent(e))
                        this.notePorts.add(e.data[0]);
                }
                this.notePorts.add(track.port);
            }
        }

        // Add fake port if empty
        if (this.portChannelOffsetMap.length === 0) {
            this.portChannelOffsetMap = [0];
        }
        // Only the ports that play notes count (the map has fillers for the unused ones),
        // And ports sharing the first 16 channels are one port
        const usedOffsets = new Set(
            [...this.notePorts].map((p) => this.portChannelOffsetMap[p] ?? 0)
        );
        this.isMultiPort = usedOffsets.size >= 2;

        // The channels that play notes, routed like the sequencer (stored, the timeline is not always copied)
        this.usedChannels.clear();
        const usedTracker = new PortTracker(this);
        for (const { tr: track, ev } of this.timeline) {
            const e = this.tracks[track].events[ev];
            if (usedTracker.update(e, track) || !isNoteOn(e)) continue;
            const offset = usedTracker.offset(track);
            if (offset !== undefined)
                this.usedChannels.add(offset + (e.statusByte & 0xf));
        }
        if (this.isMultiPort)
            SpessaLog.info(`%cMIDI Ports detected!`, ConsoleColors.recognized);
        else
            SpessaLog.info(
                `%cNo additional MIDI Ports detected.`,
                ConsoleColors.info
            );
    }
}
