import { readBinaryString } from "../../utils/byte_functions/string";
import { IndexedByteArray } from "../../utils/indexed_array";
import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors, formatTime } from "../../utils/other";
import { MIDIControllers, MIDIMessageTypes } from "../enums";
import { MIDIMessage } from "../midi_message";
import { getTempo } from "./midi_utils/midi_utils";
import type { TempoChange, TimelineEvent } from "../types";
import type { BasicMIDI } from "../basic_midi";
import type { MIDITrack } from "../midi_track";
import type { Writable } from "../../utils/writable";
import { determinePorts } from "./detect_ports";

/**
 * Reads the events of all tracks and updates everything about the song that comes from them:
 * the tempo changes, lyrics, loop points, name, key range, duration, timeline and the ports.
 */
export function parseTracks(this: Writable<BasicMIDI>) {
    SpessaLog.group("%cInterpreting MIDI events...", ConsoleColors.info);
    /**
     * For karaoke files, text events starting with @T are considered titles,
     * usually the first one is the title, and the latter is things such as "sequenced by" etc.
     */
    let karaokeHasTitle = false;

    // Reset values
    // https://github.com/spessasus/spessasynth_core/issues/20
    const tempoChanges: TempoChange[] = [{ ticks: 0, tempo: 120 }];
    const extraMetadata = new Array<MIDIMessage>();
    const lyrics = new Array<MIDIMessage>();
    const keyRange = { max: 0, min: 127 };
    this.firstNoteOn = 0;
    this.lastVoiceEventTick = 0;
    this.portChannelOffsetMap = [0];
    this.namedPorts = new Set([0]);
    this.midiChannelCount = 16;
    this.usedParts = new Set();
    this.playedDevicePorts = [];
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
    // Touhou marks the loop with a single 0 of CC 2 and CC 4.
    // A channel that also has other values of one uses it as a regular controller
    const regularControllers = new Set<number>();
    for (const { events } of this.tracks)
        for (const { statusByte, data } of events)
            if (
                (statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
                (data[0] === MIDIControllers.breathController ||
                    data[0] === MIDIControllers.footController) &&
                data[1] !== 0
            )
                regularControllers.add((statusByte << 8) | data[0]);
    const isTouhouLoopPoint = ({ statusByte, data }: MIDIMessage) =>
        data[1] === 0 && !regularControllers.has((statusByte << 8) | data[0]);

    for (let trackIndex = 0; trackIndex < this.tracks.length; trackIndex++) {
        const track: Writable<MIDITrack> = this.tracks[trackIndex];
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
                                if (isTouhouLoopPoint(e)) loopStart = e.ticks;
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
                                if (!isTouhouLoopPoint(e)) break;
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
                        }
                        break;
                    }

                    // Note on: used notes tracking and key range
                    case MIDIMessageTypes.noteOn: {
                        usedChannels.add(e.statusByte & 0x0f);
                        const note = e.data[0];
                        keyRange.min = Math.min(keyRange.min, note);
                        keyRange.max = Math.max(keyRange.max, note);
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
                    tempoChanges.push({
                        ticks: e.ticks,
                        tempo: getTempo(e)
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
                    extraMetadata.push(e);
                    break;
                }

                case MIDIMessageTypes.lyric: {
                    // Note here: .kar files sometimes just use...
                    // Lyrics instead of text because why not (of course)
                    // Perform the same check for @KMIDI KARAOKE FILE
                    // The text case below reports it
                    this.isKaraokeFile ||= eventText
                        .trimStart()
                        .startsWith("@KMIDI KARAOKE FILE");

                    if (this.isKaraokeFile) {
                        // Replace the type of the message with text
                        e.statusByte = MIDIMessageTypes.text;
                    } else {
                        // Add lyrics like a regular midi file
                        lyrics.push(e);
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
                                extraMetadata.push(e);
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
                            lyrics.push(e);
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
            extraMetadata.push(trackName);
        }
    }

    // Reverse the tempo changes, then sort them descending by ticks
    // Tracks are parsed one after another, so the changes may not be in order
    // See https://github.com/spessasus/spessasynth_core/issues/142
    tempoChanges.reverse();
    tempoChanges.sort((a, b) => b.ticks - a.ticks);
    this.tempoChanges = tempoChanges;

    SpessaLog.info(
        `%cCorrecting loops, ports and detecting notes...`,
        ConsoleColors.info
    );

    // The first note-on event of any velocity, used when no note on has a velocity above 0
    let rawFirstNoteOn = Infinity;
    for (const t of this.tracks) {
        const firstNoteOn = t.events.find(
            (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn
        );
        if (firstNoteOn)
            rawFirstNoteOn = Math.min(rawFirstNoteOn, firstNoteOn.ticks);
    }
    if (rawFirstNoteOn === Infinity) rawFirstNoteOn = 0;
    // No note-ons: the key range is not inverted
    if (keyRange.min > keyRange.max) {
        keyRange.min = 0;
        keyRange.max = 127;
    }
    this.keyRange = keyRange;

    // Loop detection, the start falls back to the first note on once the timeline gives it
    if (loopEnd === null || loopEnd === 0) {
        loopEnd = this.lastVoiceEventTick;
    }

    // Loop fix:
    // Rarely loopEnd is declared via meta, just after the last voice event, treat the loop event as voice
    // Testcase: 7. Bad Apple!! (icebhm23230 - XG).mid
    this.lastVoiceEventTick = Math.max(this.lastVoiceEventTick, loopEnd);

    // MIDI name
    // The track name of the first track. With more than 1 track, only if the first one has no notes
    if (
        !nameDetected &&
        this.tracks.length > 0 &&
        (this.tracks.length === 1 ||
            !this.tracks[0].events.some(
                (message) =>
                    message.statusByte >= MIDIMessageTypes.noteOn &&
                    message.statusByte < MIDIMessageTypes.polyPressure
            ))
    ) {
        const name = this.tracks[0].events.find(
            (message) => message.statusByte === MIDIMessageTypes.trackName
        );
        if (name) this.binaryName = name.data;
    }
    // Remove empty strings
    this.extraMetadata = extraMetadata.filter((c) => c.data.length > 0);

    // Sort lyrics (https://github.com/spessasus/spessasynth_core/issues/10)
    lyrics.sort((a, b) => a.ticks - b.ticks);
    this.lyrics = lyrics;

    // If the first event is not at 0 ticks, add a track name
    // https://github.com/spessasus/SpessaSynth/issues/145
    if (
        this.tracks.length > 0 &&
        this.tracks.every((t) => t.events[0]?.ticks !== 0)
    ) {
        this.tracks[0].addEvents(0, [
            new MIDIMessage(
                0,
                MIDIMessageTypes.trackName,
                this.binaryName?.slice() ?? new IndexedByteArray(0)
            )
        ]);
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

    // After the timeline, the port detection walks it and finds the used channels and the first note on
    const firstNoteOn = determinePorts.call(this);
    this.firstNoteOn = firstNoteOn === -1 ? rawFirstNoteOn : firstNoteOn;
    SpessaLog.info(
        `%cFirst note-on detected at: %c${this.firstNoteOn}%c ticks!`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info
    );

    this.loop = {
        start: loopStart ?? this.firstNoteOn,
        end: loopEnd,
        type: loopType
    };
    // Some songs set CC 2 back to 0 at their end, which isn't a loop start. The whole song loops then
    // Testcase: BotB 84225 djtakataka - rain girl.mid
    if (this.loop.start >= this.loop.end)
        this.loop = {
            start: this.firstNoteOn,
            end: this.lastVoiceEventTick,
            type: "hard"
        };
    SpessaLog.info(
        `%cLoop points: start: %c${this.loop.start}%c end: %c${this.loop.end}`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info,
        ConsoleColors.recognized
    );

    // Invalidate raw name if empty
    if (this.binaryName?.length === 0) {
        this.binaryName = undefined;
    }

    SpessaLog.info(
        `%cMIDI file parsed. Total tick time: %c${this.lastVoiceEventTick}%c, total seconds time: %c${formatTime(Math.ceil(this.duration))}`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info,
        ConsoleColors.recognized
    );
    SpessaLog.groupEnd();
}
