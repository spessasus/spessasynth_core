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
import type { SpessaSynthSequencer } from "./sequencer";
import { analyzeSysEx } from "../midi/midi_tools/midi_utils";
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
const KEPT_CC_RANGES = [
    [1, 5],
    [7, 31],
    [33, 37],
    [39, 83],
    [85, 87],
    [89, 95],
    [102, 119]
] as const;
const KEPT_CCS = new Set<number>();
for (const [first, last] of KEPT_CC_RANGES)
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
 * file), a SysEx the synthesizer ignores (the device may apply it), an unknown SysEx (like GS Rx. Volume),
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
                    (isValueEntry(entry) && !("channel" in entry))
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
 * Program changes, bank selects, the receive switches, drum setups and anything unknown keep their place in the file.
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
        // The receive switches keep their place: they decide the bank selects and NRPN data entries after them,
        // Which go out in file order. No kept value depends on them, so they don't send the kept values first
        case "Channel MIDI Param": {
            return (
                entry.parameter !== "rxBankSelect" &&
                entry.parameter !== "rxNRPN"
            );
        }

        case "GS Reverb Param":
        case "GS Chorus Param":
        case "GS Delay Param":
        case "GS Equalizer Param":
        case "GS Insertion Param":
        case "XG Reverb Param":
        case "XG Chorus Param":
        case "XG Variation Param":
        case "XG Insertion Param": {
            return true;
        }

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
 * Plays the MIDI file to a specific time or ticks with external MIDI playback.
 * A MIDI port carries only about a thousand messages a second, so every message can't be sent again.
 * The state tracker follows the file like the synthesizer. The values whose last write is all that matters are
 * kept in their original form (controllers, pitch wheels and pressures per channel, GS, XG and universal parameter
 * SysEx per address), everything else goes out at once in file order. Notes, CC 84 and the High Resolution Velocity
 * Prefix (CC 88, which belongs to the next note) never do. Neither do All Sound Off, All Notes Off and the omni
 * mode messages (CC 120 and 123-125): they only stop notes, and no note plays after the seek.
 * A kept value is dropped only by a reset, a later write of the same key, or the superseded skip: a message sent
 * at once first sends the kept values up to the newest kept write of what it writes, leaving out a channel value
 * (not a poly pressure) it replaces on every part the value reached. Otherwise kept values only go out later than
 * in the file, in write order (see {@link KeptValues}).
 * A message the tracker can't follow first sends everything kept (see flushesAllKept). A reset forgets it all.
 * A SysEx escape carrying a whole SysEx goes to the tracker as a SysEx too, the device reads it.
 * At the end, every receiving channel gets CC 84 when all its parts want the same note: the note of a pending
 * CC 84 (the synthesizer clears it only when a note glides), or the last note of a part with portamento on.
 * A reset on any port forgets the kept values of every port, like the synthesizer (one device) and the hardware
 * (a reset on any port resets the whole device, verified on 88emu).
 * Known limits:
 * - With several external devices on different ports, a reset on one port drops the other ports' kept values.
 * - Parts that share their channel get CC 84 only when they all want the same note. A part with Rx OFF, or
 *   receiving a channel on a device port no port of the file addresses, doesn't get it.
 * - The last note goes out as CC 84 only when portamento is on at the seek point, so a CC 65 turned on after the
 *   seek point doesn't glide from a note before it. That CC 84 sets the portamento force, which the synthesizer
 *   doesn't have then, and it stays in the controller table.
 * - Real devices may use up a CC 84 on any next note, glide or not. The seek follows the synthesizer's rule.
 * - The sostenuto pedal is kept as a value, it holds no notes after the seek.
 * The end follows the same boundary rule as the internal seek.
 * @param time in seconds, the clock is set to it after the seek.
 * @param ticks optional MIDI ticks, when given they decide where the seek stops instead of time.
 * @returns true if the MIDI file is not finished.
 */
export function setTimeToExternal(
    this: SpessaSynthSequencer,
    time: number,
    ticks: number | undefined = undefined
): boolean {
    const midi = this._midiData;
    if (!midi) {
        return false;
    }
    // Reset everything
    this.sendMIDIReset();
    this.index = 0;

    // The parts are fixed per tracker, a new song or a new channel count needs a new one.
    // It shares the sequencer's port tracker, so it resets the ports and follows the port events
    let tracker = this.seekTracker;
    let kept = this.keptValues;
    if (tracker?.parts.length !== midi.midiChannelCount || !kept) {
        tracker = new MIDIStateTracker(midi, { ports: this.ports });
        kept = new KeptValues(tracker, (message, port) =>
            this.sendMIDIMessage(message, port)
        );
        this.seekTracker = tracker;
        this.keptValues = kept;
    }
    // Starts the parts and the ports like a fresh playback
    tracker.reset();
    kept.start();
    const parts = tracker.parts;

    // Save tempo changes
    // Testcase:
    // Piano Concerto No. 2 in G minor, Op 16 - I. Cadenza (Ky6000).mid
    // With 46k changes!
    let savedTempo: MIDIMessage | undefined = undefined;
    let savedTempoTrack = 0;

    const { timeline, tracks } = midi;
    // The boundary rule of the playback
    const stopIndex = this.seekStopIndex(time, ticks);

    for (; this.index < stopIndex; this.index++) {
        const { tr: trackIndex, ev } = timeline[this.index];
        const event = tracks[trackIndex].events[ev];
        const status = event.statusByte;

        // The tracker models the external device here: a message external playback doesn't send
        // (above the song's channels, a SysEx the filter drops, a port select) never reaches it or the kept values
        // A SysEx is analyzed once, for the send decision and the tracker
        const analyzed =
            status === MIDIMessageTypes.systemExclusive
                ? analyzeSysEx(event.data, tracker.devicePort(trackIndex))
                : undefined;
        const sendPort =
            status >= 0x80
                ? this.externalSendPort(event, trackIndex, analyzed)
                : 0;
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
            if (
                action === undefined ||
                action === "apply" ||
                action === "ignore"
            )
                kept.flushAll();
            else kept.forgetAll();
            this.sendMIDIMessage(Array.from(event.toBytes()), sendPort);
            continue;
        }

        const result = tracker.process(event, trackIndex, analyzed);
        const written = result.written;
        const data = event.data;

        switch (result.kind) {
            case "voice": {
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
                        if (KEPT_CCS.has(controller) && !damaged)
                            kept.writeChannel(
                                channel,
                                controller,
                                data[1],
                                written
                            );
                        // CC 84 is a one-shot the end of the seek restores, the velocity prefix (CC 88) belongs to
                        // A note the seek doesn't send, the note stops do nothing after it
                        else if (
                            controller !== MIDIControllers.portamentoControl &&
                            controller !== MIDIControllers.undefinedCC88 &&
                            !NOTE_STOP_CCS.has(controller as MIDIController)
                        )
                            this.sendInFileOrder(
                                event,
                                trackIndex,
                                result,
                                sendPort
                            );
                        break;
                    }

                    case MIDIMessageTypes.pitchWheel: {
                        if (damaged) {
                            this.sendInFileOrder(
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
                            this.sendInFileOrder(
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
                            this.sendInFileOrder(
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
                        this.sendInFileOrder(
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
                if (
                    action !== undefined &&
                    action !== "apply" &&
                    action !== "ignore"
                ) {
                    // A reset makes everything kept before it meaningless
                    kept.forgetAll();
                    this.sendMIDIMessage(Array.from(event.toBytes()), sendPort);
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
                this.sendInFileOrder(event, trackIndex, result, sendPort);
                break;
            }

            case "reset": {
                kept.forgetAll();
                this.sendMIDIMessage(Array.from(event.toBytes()), sendPort);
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
                    this.sendInFileOrder(event, trackIndex, result, sendPort);
                break;
            }
        }
    }

    // Everything still kept, in write order
    kept.flushAll();

    // CC 84 for each receiving channel whose parts all want the same note, see the limits above
    for (const part of parts) {
        const rx = part.rxChannel;
        if (
            rx < 0 ||
            rx >= parts.length ||
            // The file can't send on a device port none of its ports addresses
            !tracker.channelHasFilePort(rx)
        )
            continue;
        const receivers = tracker.receivers(rx >> 4, rx & 0x0f);
        // Once per channel, from its first part
        if (receivers[0] !== part.channel) continue;
        let note = -1;
        for (const p of receivers) {
            const other = parts[p];
            // A pending CC 84, or the last note of a part with portamento on
            const wanted =
                other.portamentoForce ||
                (other.portamentoNoteFromNote &&
                    other.controllers[MIDIControllers.portamentoOnOff] >= 8192)
                    ? other.portamentoNote
                    : -1;
            if (wanted < 0 || (note >= 0 && wanted !== note)) {
                note = -1;
                break;
            }
            note = wanted;
        }
        // A damaged CC 84 (a value of 128 or more) can't be sent as one, the synthesizer keeps it as it is
        if (note < 0 || note > 0x7f) continue;
        this.sendMIDIMessage(
            [
                MIDIMessageTypes.controllerChange | (rx & 0x0f),
                MIDIControllers.portamentoControl,
                note
            ],
            rx >> 4
        );
    }

    // Restoring tempo
    if (savedTempo) {
        this.callEvent("metaEvent", {
            event: savedTempo,
            trackIndex: savedTempoTrack
        });
    }

    return this.completeSeek(stopIndex, time);
}

/**
 * Sends a message at once in file order. Before it goes out, everything kept goes out when the tracker can't follow it
 * (flushesAllKept), otherwise the kept values up to the newest kept write of what it writes (KeptValues.flushFor).
 * @param event The message.
 * @param trackIndex Its track.
 * @param result The tracker's result for it.
 * @param sendPort The device port external playback sends it on (decided once per event), unused for a meta event.
 */
export function sendInFileOrder(
    this: SpessaSynthSequencer,
    event: MIDIMessage,
    trackIndex: number,
    result: TrackerResult,
    sendPort: number
) {
    const kept = this.keptValues!;
    if (flushesAllKept(event, result)) kept.flushAll();
    else kept.flushFor(result.written);
    if (event.statusByte >= 0x80)
        this.sendMIDIMessage(Array.from(event.toBytes()), sendPort);
    // A meta event is reported (and a port event can't get here, the tracker took it)
    else this.processEvent(event, trackIndex);
}
