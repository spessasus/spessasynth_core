import { MIDIMessage } from "../midi/midi_message";
import { ConsoleColors } from "../utils/other";
import { SpessaLog } from "../utils/loggin";
import * as MIDIUtils from "../midi/midi_tools/midi_utils";
import type { SpessaSynthSequencer } from "./sequencer";
import type * as AnalyzedMessage from "../midi/midi_tools/analyzed_message";
import {
    type MIDIController,
    type MIDIMessageType,
    MIDIMessageTypes
} from "../midi/enums";

/**
 * If a message is a file's F5 port select (also written as a SysEx escape). It is for live input,
 * the file already has its ports (the MIDI Port meta event): it is never sent externally, and the internal path skips
 * it too, since the synth would ignore it with a log on every seek.
 * @param event The message.
 */
function isFilePortSelect(event: MIDIMessage) {
    return (
        (event.statusByte === MIDIMessageTypes.systemExclusive &&
            event.data[0] === 0xf5) ||
        (event.statusByte === MIDIMessageTypes.systemExclusiveEscape &&
            event.data[0] === 0xf0 &&
            event.data[1] === 0xf5)
    );
}

/**
 * The device port external playback sends a message on (status 0x80 and up), the same decision for playback
 * and the external seek.
 * @param event The message.
 * @param trackIndex The index of the track the message belongs to.
 * @param analyzed A System Exclusive already analyzed from the track's device port, analyzed here when needed
 * and not given.
 * @returns The device port, or -1 when the message isn't sent: a port select, a message other than a SysEx
 * on a port above the song's channels, a SysEx the filter below drops.
 */
export function externalSendPort(
    this: SpessaSynthSequencer,
    event: MIDIMessage,
    trackIndex: number,
    analyzed?: readonly AnalyzedMessage.SysEx[]
) {
    if (isFilePortSelect(event)) return -1;
    const ports = this.ports!;
    const portOffset = ports.offset(trackIndex);
    const devicePort = ports.devicePort(trackIndex);
    if (event.statusByte !== MIDIMessageTypes.systemExclusive)
        return portOffset === undefined ? -1 : devicePort;
    // Only a SysEx above the song's channels or from a port without notes needs a decision
    if (portOffset !== undefined && !ports.isSilent(trackIndex))
        return devicePort;
    analyzed ??= MIDIUtils.analyzeSysEx(event.data, devicePort);
    const count = this._midiData!.midiChannelCount;
    // Above the song's channels only a recognized SysEx goes out, when every entry is global
    // Or reaches one of the song's channels (the decision uses the song's own channel count,
    // Never the synth's, which an earlier song may have grown)
    if (portOffset === undefined) {
        if (analyzed.length === 0) return -1;
        for (const r of analyzed)
            if (
                r.type === "Other With Data" ||
                ("part" in r && (r.part < 0 || r.part >= count))
            )
                return -1;
    }
    return ports.sysExSendPort(trackIndex, event.data, analyzed);
}

/**
 * Processes a MIDI event: external playback sends its bytes, otherwise {@link dispatchEvent} plays it.
 * @param event The MIDI event to process.
 * @param trackIndex The index of the track the event belongs to.
 */
export function processEventInternal(
    this: SpessaSynthSequencer,
    event: MIDIMessage,
    trackIndex: number
) {
    // A file can't hold a system reset (FF starts a meta event there), so one in a song built in code is ignored.
    // The seek skips it too
    if (event.statusByte === MIDIMessageTypes.reset) return;
    if (
        this.externalMIDIPlayback && // Do not send meta events
        event.statusByte >= 0x80
    ) {
        const sendPort = this.externalSendPort(event, trackIndex);
        if (sendPort >= 0)
            this.sendMIDIMessage(
                // SysEx escape sends its bytes as-is, synth does not parse them
                Array.from(event.toBytes()),
                sendPort
            );
        return;
    }
    this.dispatchEvent(event, trackIndex);
}

/**
 * Plays a MIDI event on the synthesizer, or reports a meta event.
 * @param event The MIDI event.
 * @param trackIndex The index of the track the event belongs to.
 */
export function dispatchEventInternal(
    this: SpessaSynthSequencer,
    event: MIDIMessage,
    trackIndex: number
) {
    // The synth would ignore a file's port select with a log, every seek replays it, so it stops here
    if (isFilePortSelect(event)) return;
    // Undefined when the song has no channels on the track's device port: its voice messages are dropped.
    // Its SysEx still reaches the synth from that port, so the global parameters (resets, master settings) apply.
    // A reset on any port resets the whole device. Verified on 88emu.
    // Testcase: 43551.KYC.mid (a GS reset for an unused port B resets port A's drum part too)
    const portOffset = this.ports!.offset(trackIndex);
    const devicePort = this.ports!.devicePort(trackIndex);

    const offset = portOffset ?? this.synth.midiChannels.length;
    let status: MIDIMessageType;
    let channel = 0;
    if (event.statusByte >= 0x80 && event.statusByte < 0xf0) {
        if (portOffset === undefined) return;
        // Voice message
        status = (event.statusByte & 0xf0) as MIDIMessageType;
        channel = event.statusByte & 0x0f;
    } else {
        status = event.statusByte;
    }

    channel += offset;
    /*
     Process the event
     Note: We do not use the .sendMessage on the synth here
     as it does not allow us to use more than 16 channels,
     which we need since the sequencer handles multi-port stuff, not the synth!
    */
    switch (status) {
        case MIDIMessageTypes.noteOn: {
            // Sanity check
            let playingNotes = this.playingNotes[channel];
            if (!playingNotes) {
                while (this.playingNotes.length <= channel)
                    this.playingNotes.push(new Map<number, number>());
                playingNotes = this.playingNotes[channel];
            }

            const velocity = event.data[1];
            if (velocity > 0) {
                this.synth.noteOn(channel, event.data[0], velocity);
                playingNotes.set(event.data[0], velocity);
            } else {
                this.synth.noteOff(channel, event.data[0]);
                playingNotes.delete(event.data[0]);
            }
            break;
        }

        case MIDIMessageTypes.noteOff: {
            // Sanity check
            let playingNotes = this.playingNotes[channel];
            if (!playingNotes) {
                while (this.playingNotes.length <= channel)
                    this.playingNotes.push(new Map<number, number>());
                playingNotes = this.playingNotes[channel];
            }

            this.synth.noteOff(channel, event.data[0]);
            playingNotes.delete(event.data[0]);
            break;
        }

        case MIDIMessageTypes.pitchWheel: {
            this.synth.pitchWheel(
                channel,
                (event.data[1] << 7) | event.data[0]
            );
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            this.synth.controllerChange(
                channel,
                event.data[0] as MIDIController,
                event.data[1]
            );
            break;
        }

        case MIDIMessageTypes.programChange: {
            this.synth.programChange(channel, event.data[0]);
            break;
        }

        case MIDIMessageTypes.polyPressure: {
            this.synth.polyPressure(channel, event.data[0], event.data[1]);
            break;
        }

        case MIDIMessageTypes.channelPressure: {
            this.synth.channelPressure(channel, event.data[0]);
            break;
        }

        case MIDIMessageTypes.systemExclusive: {
            // From the track's device port, part messages resolve per group of 4 ports from it.
            // Also above the song's channels (the sequencer never passes port -1).
            // The synth drops what reaches no existing part, channels left by an earlier song get no voice messages
            this.synth.systemExclusive(event.data, { port: devicePort });
            break;
        }

        // Recognized but ignored (the tempo is already in the song's event times)
        case MIDIMessageTypes.setTempo:
        case MIDIMessageTypes.timeSignature:
        case MIDIMessageTypes.endOfTrack:
        case MIDIMessageTypes.midiChannelPrefix:
        case MIDIMessageTypes.songPosition:
        case MIDIMessageTypes.activeSensing:
        case MIDIMessageTypes.keySignature:
        case MIDIMessageTypes.sequenceNumber:
        case MIDIMessageTypes.systemExclusiveEscape:
        case MIDIMessageTypes.text:
        case MIDIMessageTypes.lyric:
        case MIDIMessageTypes.copyright:
        case MIDIMessageTypes.trackName:
        case MIDIMessageTypes.marker:
        case MIDIMessageTypes.cuePoint:
        case MIDIMessageTypes.instrumentName:
        case MIDIMessageTypes.programName: {
            break;
        }

        // Yamaha's port event is sequencer-specific, the tracker ignores the other ones
        case MIDIMessageTypes.sequenceSpecific:
        case MIDIMessageTypes.midiPort: {
            // Tracks without notes switch too, MuseScore puts the channel setups there
            this.ports!.update(event, trackIndex);
            break;
        }

        default: {
            SpessaLog.info(
                `%cUnrecognized Event: %c${event.statusByte.toString(16)}`,
                ConsoleColors.warn,
                ConsoleColors.unrecognized
            );
            break;
        }
    }
    if (status >= 0 && status < 0x80) {
        this.callEvent("metaEvent", {
            event,
            trackIndex
        });
    }
}
