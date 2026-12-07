import { MIDIMessage } from "../midi/midi_message";
import { ConsoleColors } from "../utils/other";
import { SpessaLog } from "../utils/loggin";
import { readBigEndian } from "../utils/byte_functions/big_endian";
import type { SpessaSynthSequencer } from "./sequencer";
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
 * Processes a MIDI event.
 * @param event The MIDI event to process.
 * @param trackIndex The index of the track the event belongs to.
 */
export function processEventInternal(
    this: SpessaSynthSequencer,
    event: MIDIMessage,
    trackIndex: number
) {
    // Seeking goes through here too
    if (isFilePortSelect(event)) return;

    const offset =
        this.midiPortChannelOffsets[this.currentMIDIPorts[trackIndex]] ?? 0;

    if (
        this.externalMIDIPlayback && // Do not send meta events
        event.statusByte >= 0x80
    ) {
        this.sendMIDIMessage(
            // SysEx escape sends its bytes as-is, synth does not parse them
            event.statusByte === MIDIMessageTypes.systemExclusiveEscape
                ? [...event.data]
                : [event.statusByte, ...event.data],
            offset
        );
        return;
    }
    const track = this._midiData!.tracks[trackIndex];
    let status: MIDIMessageType;
    let channel = 0;
    if (event.statusByte >= 0x80 && event.statusByte < 0xf0) {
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
            // Empty tracks cannot cc change
            if (this._midiData!.isMultiPort && track.channels.size === 0) {
                return;
            }
            this.synth.controllerChange(
                channel,
                event.data[0] as MIDIController,
                event.data[1]
            );
            break;
        }

        case MIDIMessageTypes.programChange: {
            // Empty tracks cannot program change
            if (this._midiData!.isMultiPort && track.channels.size === 0) {
                return;
            }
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
            this.synth.systemExclusive(event.data, offset);
            break;
        }

        case MIDIMessageTypes.setTempo: {
            const tempoBPM = 60_000_000 / readBigEndian(event.data, 3);
            this.oneTickToSeconds =
                60 / (tempoBPM * this._midiData!.timeDivision);
            if (this.oneTickToSeconds === 0) {
                this.oneTickToSeconds =
                    60 / (120 * this._midiData!.timeDivision);
                SpessaLog.info("invalid tempo! falling back to 120 BPM");
            }
            break;
        }

        // Recognized but ignored
        case MIDIMessageTypes.timeSignature:
        case MIDIMessageTypes.endOfTrack:
        case MIDIMessageTypes.midiChannelPrefix:
        case MIDIMessageTypes.songPosition:
        case MIDIMessageTypes.activeSensing:
        case MIDIMessageTypes.keySignature:
        case MIDIMessageTypes.sequenceNumber:
        case MIDIMessageTypes.systemExclusiveEscape:
        case MIDIMessageTypes.sequenceSpecific:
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

        case MIDIMessageTypes.midiPort: {
            this.assignMIDIPort(trackIndex, event.data[0]);
            break;
        }

        case MIDIMessageTypes.reset: {
            this.synth.reset();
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
