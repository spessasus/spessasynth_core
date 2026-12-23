import { MIDIMessage } from "../midi/midi_message";
import type { SysExAcceptedArray } from "../midi/types";
import type * as AnalyzedMessage from "../midi/midi_tools/analyzed_message";
import {
    MIDIStateTracker,
    type TrackerResult
} from "../midi/midi_tools/state_tracker/midi_state_tracker";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../midi/enums";
import { isSystemReset } from "../midi/midi_tools/state_tracker/system_rules";
import type { SpessaSynthSequencer } from "./sequencer";
import { analyzeSysEx } from "../midi/midi_tools/midi_utils";
import { synthSeekTarget } from "./seek_target_synth";
import { externalSeekTarget } from "./seek_target_external";
import {
    KEPT_CHANNEL_PRESSURE,
    KEPT_PITCH_WHEEL,
    KEPT_POLY_PRESSURE,
    KeptValues
} from "./kept_values";

// The controllers whose value is all that matters, kept and sent once: 1-31 and their LSBs 33-63
// (but the data entry), the switches and sound controllers 64-95 (but the one-shots: the portamento control and
// The High Resolution Velocity Prefix 88, which belong to the next note) and the undefined 102-119.
// The bank select, data entry, data increment and decrement, the parameter selection, CC 84, CC 88
// And the channel mode messages 120-127 aren't values. The sostenuto pedal is kept too, though it holds
// The notes playing when it is pressed (no note plays in the seek)
const KEPT_CCS = new Set<number>();
for (const [first, last] of [
    [1, 5],
    [7, 31],
    [33, 37],
    [39, 83],
    [85, 87],
    [89, 95],
    [102, 119]
])
    for (let cc = first; cc <= last; cc++) KEPT_CCS.add(cc);

/**
 * The channel mode messages that only stop notes. No note plays after the seek, so they aren't sent.
 */
const NOTE_STOP_CCS = new Set<MIDIController>([
    MIDIControllers.allSoundOff,
    MIDIControllers.allNotesOff,
    MIDIControllers.omniModeOff,
    MIDIControllers.omniModeOn
] as const);

/**
 * If a message sent at once sends everything kept before it, because the tracker can't
 * tell which kept values it changes or how. A routing change (the kept values reach the parts they reached in the
 * file), a SysEx the synthesizer ignores (the device may apply it), an unknown SysEx or a parameter the synthesizer
 * has no sound for (like GS Rx. Volume or XG Rcv VOLUME, the device applies it),
 * a SysEx with global or effect values (not noted per part), a SysEx packet without the closing F7 (nothing may
 * go out between it and its continuation), data increment and decrement (a relative change of the selected
 * parameter), a voice message with a data byte of 128 or more (a damaged file, the tracker doesn't follow
 * what it writes) and every SysEx escape (the device reads its raw bytes).
 * @param event The message.
 * @param result The tracker's result for it.
 */
function flushesAllKept(event: MIDIMessage, result: TrackerResult) {
    switch (result.kind) {
        case "voice": {
            const data = event.data;
            const controller = data[0];
            return (
                controller > 0x7f ||
                data[1] > 0x7f ||
                ((event.statusByte & 0xf0) ===
                    MIDIMessageTypes.controllerChange &&
                    (controller === MIDIControllers.dataIncrement ||
                        controller === MIDIControllers.dataDecrement))
            );
        }

        case "sysex": {
            if (
                event.data[event.data.length - 1] !== 0xf7 ||
                result.routingChanged ||
                result.sysExAction === "ignore" ||
                result.analyzed.length === 0
            )
                return true;
            for (const entry of result.analyzed)
                if (
                    entry.type === "Other With Data" ||
                    entry.type === "Ignored Param" ||
                    (isValueEntry(entry) && !("part" in entry))
                )
                    return true;
            return false;
        }

        default: {
            return event.statusByte === MIDIMessageTypes.systemExclusiveEscape;
        }
    }
}

const KEY_GS = 0;
const KEY_XG = 1;
const KEY_UNIVERSAL = 2;

/**
 * If an analyzed entry is a plain part or system value: its last write is all that matters.
 * Program changes, bank selects, drum setups and anything unknown keep their place in the file.
 * @param entry The analyzed entry.
 */
function isValueEntry(entry: AnalyzedMessage.SysEx) {
    switch (entry.type) {
        case "Controller Change": {
            return KEPT_CCS.has(entry.controller);
        }

        // A system mode change acts like a reset
        case "Global MIDI Param": {
            return entry.parameter !== "system";
        }

        // The routing parameters (Rx, drum map, EFX assign) never get here, they change the routing.
        // TONE MAP-0 NUMBER keeps its place like a bank select, since it acts at the next program change.
        // A kept copy would reach a device after that program change, or be forgotten at a reset that keeps it
        case "Channel MIDI Param": {
            return entry.parameter !== "toneMap0";
        }

        case "GS Reverb Param":
        case "GS Chorus Param":
        case "GS Delay Param":
        case "GS Equalizer Param":
        case "GS Insertion Param":
        case "XG Reverb Param":
        case "XG Chorus Param":
        case "XG Variation Param":
        case "XG Insertion Param":
        case "Controller Matrix": {
            return true;
        }

        // The tunings keep their place: a GS scale tuning can write several notes at once and the
        // MIDI Tuning Standard messages several keys or channels, so the key of one message doesn't name one value
        default: {
            return false;
        }
    }
}

/**
 * The key of a SysEx value: a GS DT1, an XG parameter change or a universal device control message
 * (master volume, balance, tuning and the GM2 global parameters) where every entry is a value.
 * The device ID is part of the key: with several external devices each one keeps its own value.
 * @param data The message data, without the F0 byte.
 * @param analyzed Its entries.
 * @param devicePort The device port it came from, a part address depends on it.
 * @returns The kind, device port, device ID, address and length packed in one number,
 * or -1 if the message keeps its place in the file.
 */
function sysExValueKey(
    data: SysExAcceptedArray,
    analyzed: readonly AnalyzedMessage.SysEx[],
    devicePort: number
) {
    // A packet without the closing F7 is continued by an escape, it keeps its place
    if (
        analyzed.length === 0 ||
        devicePort > 0xff ||
        data.length > 0xf_ff ||
        data[data.length - 1] !== 0xf7
    )
        return -1;
    for (const entry of analyzed) if (!isValueEntry(entry)) return -1;
    let kind: number;
    let address: number;
    let deviceID = data[1];
    // 41 dev 42 12 a1 a2 a3 data... sum F7
    if (
        data[0] === 0x41 &&
        data[2] === 0x42 &&
        data[3] === 0x12 &&
        data.length >= 9
    ) {
        kind = KEY_GS;
        address = (data[4] << 14) | (data[5] << 7) | data[6];
    }
    // 43 1n 4C a1 a2 a3 data... F7
    else if (
        data[0] === 0x43 &&
        (data[1] & 0xf0) === 0x10 &&
        data[2] === 0x4c &&
        data.length >= 7
    ) {
        kind = KEY_XG;
        deviceID &= 0x0f;
        address = (data[3] << 14) | (data[4] << 7) | data[5];
    }
    // 7F dev 04 nn data... F7
    else if (data[0] === 0x7f && data[2] === 0x04 && data.length >= 5) {
        kind = KEY_UNIVERSAL;
        // GM2 Global Parameter Control (05): the analyzer reads one-byte slot paths, parameter IDs and values,
        // And only the first parameter. A message with exactly one (7F dev 04 05 01 01 01 01 slot id value F7)
        // Is keyed by its slot path LSB and parameter ID, one with more keeps its place in the file
        if (data[3] === 0x05) {
            if (data.length !== 12) return -1;
            address = (0x05 << 14) | (data[8] << 7) | data[9];
        } else address = data[3] << 14;
    } else return -1;
    // 2 + 8 + 7 + 21 + 12 bits, below 2^53
    return (
        (((kind * 0x1_00 + devicePort) * 0x80 + (deviceID & 0x7f)) *
            0x20_00_00 +
            address) *
            0x10_00 +
        data.length
    );
}

/**
 * Where a seek sends its messages: the synthesizer ({@link synthSeekTarget}) or the external MIDI output
 * ({@link externalSeekTarget}). A seek uses one target from its start to its end.
 * @internal
 */
export interface SeekTarget {
    /**
     * If CC 88 and the note stops are kept as values and CC 84 goes out in file order. The synthesizer writes every
     * controller into its table, a device gets none of them (they belong to notes the seek doesn't send).
     */
    readonly keepsOneShots: boolean;
    /**
     * If everything kept goes out before every MIDI message sent at once, resets included. Otherwise only the
     * kept values the message needs go out first (KeptValues.flushFor) and a reset forgets them, which saves
     * messages on a slow MIDI cable but trusts the tracker's guess of the parts a message reaches.
     */
    readonly flushesBeforeEveryMessage: boolean;
    /**
     * The device port a message goes out on, or -1 when the target doesn't get it.
     * The tracker and the kept values don't see a message the target doesn't get.
     * @param event The message.
     * @param trackIndex Its track.
     * @param analyzed Its analysis, for a SysEx.
     */
    sendPort(
        event: MIDIMessage,
        trackIndex: number,
        analyzed: readonly AnalyzedMessage.SysEx[] | undefined
    ): number;
    /**
     * Sends a message of the file at once (a meta event is only reported).
     * @param event The message.
     * @param trackIndex Its track.
     * @param sendPort The device port from {@link sendPort}.
     */
    sendAtOnce(event: MIDIMessage, trackIndex: number, sendPort: number): void;
    /**
     * Sends a kept value.
     * @param message The message bytes: a channel message for the channel on the port, or a SysEx with its F0 byte.
     * @param port The device port.
     */
    sendKept(message: number[], port: number): void;
    /**
     * Restores what the notes left (the seek sends no notes), after everything kept went out.
     * @param tracker The seek's tracker, at the seek's target.
     */
    finish(tracker: MIDIStateTracker): void;
}

/**
 * Plays the MIDI file to a specific time or ticks, for the synthesizer or for external MIDI playback.
 * The synthesizer knows nothing about seeking: it gets reduced messages like a device would.
 * A MIDI port carries only about a thousand messages a second, so every message can't be sent again.
 * The state tracker follows the file on its own, like it would for any device: it never reads the synthesizer.
 * The values whose last write is all that matters are kept in their original form (controllers, pitch wheels
 * and pressures per channel, GS, XG and universal parameter SysEx per address), everything else goes out at once
 * in file order. Notes never do. For a device, CC 84, the High Resolution Velocity Prefix (CC 88, which belongs to
 * the next note) and All Sound Off, All Notes Off and the omni mode messages (CC 120 and 123-125, they only stop
 * notes) don't either (see {@link SeekTarget.keepsOneShots}).
 * A kept value is dropped only by a reset, a later write of the same key, or the superseded skip of a device
 * target: a message sent at once first sends the kept values up to the newest kept write of what it writes,
 * leaving out a channel value (not a poly pressure) it replaces on every part the value reached. Otherwise kept
 * values only go out later than in the file, in write order (see {@link KeptValues}).
 * A message the tracker can't follow first sends everything kept (see flushesAllKept). A reset forgets it all for a
 * device, the synthesizer gets it before the reset.
 * A SysEx escape carrying a whole SysEx goes to the tracker as a SysEx too, the device reads it.
 * At the end the target restores what the notes left ({@link SeekTarget.finish}).
 * A reset on any port forgets the kept values of every port, like the synthesizer (one device) and the hardware
 * (a reset on any port resets the whole device, verified on 88emu).
 * The end follows the boundary rule of the playback: without an active loop it plays the whole last
 * tick and leaves the position at the end, so the next tick finishes the song. With an active loop, a seek to the
 * loop end or later stops before the loop end's tick, and the next tick goes on like playback.
 * Event listeners are called during the seek and must not change the sequencer (see
 * {@link SpessaSynthSequencer.onEventCall}).
 * Known limits:
 * - A channel whose receiving parts want different notes, or where some want none, gets no CC 84 from a device
 *   seek, and neither does a part that listens to a device port no port of the file addresses.
 * - The sostenuto pedal is kept as a value, it holds no notes after the seek.
 * - The tracker doesn't know the synthesizer's own settings, so the note state set at the end can differ from
 *   playback with a locked controller (CC 5, 65 or 84), a locked system, a muted channel, a preset lock, black MIDI
 *   mode, a preset the host gives through onMissingPreset, drum keys with note on reception off, MIDI Tuning
 *   Standard tunings, the host's key shift settings, or a device ID the synthesizer is set to (the tracker accepts
 *   the SysEx of every device ID).
 * - The device limits of {@link externalSeekTarget}.
 * - After the GS reset of an external seek, a device keeps a TONE MAP-0 that a program change already used. Program
 *   changes before the file's TONE MAP-0 can play another map than from a fresh start.
 * @param time in seconds, the clock is set to it after the seek.
 * @param ticks optional MIDI ticks, when given they decide where the seek stops instead of time.
 * @returns true if the MIDI file is not finished.
 */
export function seek(
    this: SpessaSynthSequencer,
    time: number,
    ticks: number | undefined = undefined
): boolean {
    this.positionChanges++;
    const midi = this._midiData;
    if (!midi) {
        return false;
    }
    const target = this.externalMIDIPlayback
        ? externalSeekTarget.call(this)
        : synthSeekTarget.call(this);
    // Reset everything
    this.sendMIDIReset();
    this.index = 0;

    // The parts are fixed per tracker, a new song or a new channel count needs a new one.
    // It shares the sequencer's port tracker, so it resets the ports and follows the port events
    let tracker = this.seekTracker;
    let kept = this.keptValues;
    if (tracker?.parts.length !== midi.midiChannelCount || !kept) {
        tracker = new MIDIStateTracker(midi, { ports: this.ports });
        kept = new KeptValues(tracker);
        this.seekTracker = tracker;
        this.keptValues = kept;
    }
    // Starts the parts and the ports like a fresh playback
    tracker.reset();
    kept.start((message, port) => target.sendKept(message, port));

    // Save tempo changes
    // Testcase:
    // Piano Concerto No. 2 in G minor, Op 16 - I. Cadenza (Ky6000).mid
    // With 46k changes!
    let savedTempo: MIDIMessage | undefined = undefined;
    let savedTempoTrack = 0;

    const { timeline, tracks } = midi;
    // The boundary rule of the playback
    const stopIndex = seekStopIndex.call(this, time, ticks);

    for (; this.index < stopIndex; this.index++) {
        const { tr: trackIndex, ev } = timeline[this.index];
        const event = tracks[trackIndex].events[ev];
        const status = event.statusByte;
        // Playback ignores a system reset event (FF), a file can't hold one
        if (status === MIDIMessageTypes.reset) continue;

        // A SysEx is analyzed once, for the target's send decision and the tracker
        const devicePort = tracker.devicePort(trackIndex);
        const analyzed =
            status === MIDIMessageTypes.systemExclusive
                ? analyzeSysEx(event.data, devicePort)
                : undefined;
        const sendPort = target.sendPort(event, trackIndex, analyzed);
        if (sendPort < 0) continue;
        // A SysEx escape carrying a whole SysEx goes out as it is and the device reads it,
        // So the tracker gets it as a SysEx (rare, the allocation is fine). It sends everything kept first, or resets
        if (
            status === MIDIMessageTypes.systemExclusiveEscape &&
            event.data[0] === 0xf0
        ) {
            const action = tracker.process(
                new MIDIMessage(
                    event.ticks,
                    MIDIMessageTypes.systemExclusive,
                    event.data.slice(1)
                ),
                trackIndex
            ).sysExAction;
            if (isSystemReset(action)) kept.forgetAll();
            else kept.flushAll();
            target.sendAtOnce(event, trackIndex, sendPort);
            continue;
        }

        const result = tracker.process(event, trackIndex, analyzed);
        const written = result.written;
        const data = event.data;

        switch (result.kind) {
            case "voice": {
                // A voice message on a port without the song's channels reaches nothing, playback drops it too
                // (only the synthesizer target gets here with one, external playback doesn't send it)
                if (result.channel < 0) break;
                // A message the seek sends with a data byte of 128 or more (a damaged file) goes out as it is,
                // Like playback sends it. It is never kept, a controller or key number like that would land
                // In another slot. What the seek doesn't send (notes, CC 84 and 88, the note stops) stays dropped
                const damaged = data[0] > 0x7f || data[1] > 0x7f;
                const channel = result.channel;
                switch (status & 0xf0) {
                    // Notes aren't sent, the tracker keeps the portamento state they leave
                    case MIDIMessageTypes.noteOn:
                    case MIDIMessageTypes.noteOff: {
                        break;
                    }

                    case MIDIMessageTypes.controllerChange: {
                        const controller = data[0];
                        const isOneShot =
                            controller === MIDIControllers.portamentoControl ||
                            controller === MIDIControllers.undefinedCC88 ||
                            NOTE_STOP_CCS.has(controller as MIDIController);
                        // A target that keeps the one-shots gets CC 84 in file order: a reset leaves CC 84 in the
                        // Controller table but would forget a kept one. The note state is set at the end anyway
                        const keep =
                            KEPT_CCS.has(controller) ||
                            (isOneShot &&
                                target.keepsOneShots &&
                                controller !==
                                    MIDIControllers.portamentoControl);
                        if (keep && !damaged)
                            kept.writeChannel(
                                channel,
                                controller,
                                data[1],
                                written
                            );
                        else if (!isOneShot || target.keepsOneShots)
                            sendInFileOrder(
                                target,
                                kept,
                                event,
                                trackIndex,
                                result,
                                sendPort
                            );
                        break;
                    }

                    case MIDIMessageTypes.pitchWheel: {
                        if (damaged) {
                            sendInFileOrder(
                                target,
                                kept,
                                event,
                                trackIndex,
                                result,
                                sendPort
                            );
                            break;
                        }
                        kept.writeChannel(
                            channel,
                            KEPT_PITCH_WHEEL,
                            (data[1] << 7) | data[0],
                            written
                        );
                        break;
                    }

                    case MIDIMessageTypes.channelPressure: {
                        if (damaged) {
                            sendInFileOrder(
                                target,
                                kept,
                                event,
                                trackIndex,
                                result,
                                sendPort
                            );
                            break;
                        }
                        kept.writeChannel(
                            channel,
                            KEPT_CHANNEL_PRESSURE,
                            data[0],
                            written
                        );
                        break;
                    }

                    case MIDIMessageTypes.polyPressure: {
                        if (damaged) {
                            sendInFileOrder(
                                target,
                                kept,
                                event,
                                trackIndex,
                                result,
                                sendPort
                            );
                            break;
                        }
                        kept.writeChannel(
                            channel,
                            KEPT_POLY_PRESSURE + data[0],
                            data[1],
                            written
                        );
                        break;
                    }

                    /*
                    Program change cannot be skipped.
                    Some MIDIs edit drums via sysEx and skipping program changes causes them to be sent after, resetting the params.
                    Testcase: (GS88Pro)Th19_1S(KR.Palto47)
                     */
                    default: {
                        sendInFileOrder(
                            target,
                            kept,
                            event,
                            trackIndex,
                            result,
                            sendPort
                        );
                        break;
                    }
                }
                break;
            }

            case "sysex": {
                const action = result.sysExAction;
                if (isSystemReset(action)) {
                    // A target that gets everything kept before every message (the synthesizer) gets it here too.
                    // That is right whether it applies the reset or not: the tracker accepts every device ID,
                    // The synthesizer may ignore a reset for another one.
                    // Otherwise the reset makes everything kept before it meaningless, which saves messages
                    if (target.flushesBeforeEveryMessage) kept.flushAll();
                    else kept.forgetAll();
                    target.sendAtOnce(event, trackIndex, sendPort);
                    break;
                }
                const key =
                    action === "apply" && !result.routingChanged
                        ? sysExValueKey(
                              data,
                              result.analyzed,
                              tracker.devicePort(trackIndex)
                          )
                        : -1;
                if (key >= 0) {
                    // Sent on the port decided now, the track's port may change later
                    kept.writeSysEx(key, event, sendPort, written);
                    break;
                }
                sendInFileOrder(
                    target,
                    kept,
                    event,
                    trackIndex,
                    result,
                    sendPort
                );
                break;
            }

            case "port": {
                // The tracker already switched the track's port, the event is only reported
                this.callEvent("metaEvent", { event, trackIndex });
                break;
            }

            default: {
                if (status === MIDIMessageTypes.setTempo) {
                    savedTempo = event;
                    savedTempoTrack = trackIndex;
                } else
                    sendInFileOrder(
                        target,
                        kept,
                        event,
                        trackIndex,
                        result,
                        sendPort
                    );
                break;
            }
        }
    }

    // Everything still kept, in write order
    kept.flushAll();
    // The notes held at the target never sounded, resuming must not strike them again
    for (const notes of this.playingNotes) notes.clear();
    target.finish(tracker);

    // Restoring tempo
    if (savedTempo) {
        this.callEvent("metaEvent", {
            event: savedTempo,
            trackIndex: savedTempoTrack
        });
    }

    this.index = stopIndex;
    // Without an active loop, a seek that reached the song end leaves the position at the end,
    // And the next tick finishes the song like playback
    const finished = !this.loopActive && stopIndex >= this.timing.endIndex;
    if (finished) {
        // After every restored value, so the stop really stops
        this.sendMIDIAllOff();
        time = midi.duration;
    }
    if (this.paused) {
        this.pausedTime = time;
    }
    this.recalculateStartTime(time);
    return !finished;
}

/**
 * Where a seek stops, by the boundary rule of the playback (see processTick).
 * The end is decided in ticks and indexes, never by comparing summed times.
 * @param time the target time in seconds, used when ticks are not given.
 * @param ticks the target MIDI ticks.
 * @returns the first timeline index the seek leaves out.
 * @internal
 */
export function seekStopIndex(
    this: SpessaSynthSequencer,
    time: number,
    ticks: number | undefined
) {
    const m = this._midiData!;
    const timing = this.timing;
    timing.update();
    const target =
        ticks === undefined
            ? timing.firstIndexAtTime(time)
            : timing.firstIndexAtTick(ticks);
    // A seek never applies an active loop's end tick, the next tick plays it (or loops before it)
    if (this.loopActive) return Math.min(target, timing.loopSeekIndex);
    // At the end, the whole last tick plays
    if (
        ticks === undefined ? time >= m.duration : ticks >= m.lastVoiceEventTick
    )
        return timing.endIndex;
    return Math.min(target, timing.endIndex);
}

/**
 * Sends a message at once in file order. Before it goes out, everything kept goes out when the target wants that
 * ({@link SeekTarget.flushesBeforeEveryMessage}) or the tracker can't follow the message (flushesAllKept),
 * otherwise the kept values up to the newest kept write of what it writes (KeptValues.flushFor).
 * @param target The seek's target.
 * @param kept The seek's kept values.
 * @param event The message.
 * @param trackIndex Its track.
 * @param result The tracker's result for it.
 * @param sendPort The device port from {@link SeekTarget.sendPort}.
 */
function sendInFileOrder(
    target: SeekTarget,
    kept: KeptValues,
    event: MIDIMessage,
    trackIndex: number,
    result: TrackerResult,
    sendPort: number
) {
    if (
        (target.flushesBeforeEveryMessage && event.statusByte >= 0x80) ||
        flushesAllKept(event, result)
    )
        kept.flushAll();
    else kept.flushFor(result.written);
    target.sendAtOnce(event, trackIndex, sendPort);
}
