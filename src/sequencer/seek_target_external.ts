import { MIDIControllers, MIDIMessageTypes } from "../midi/enums";
import type { SpessaSynthSequencer } from "./sequencer";
import type { SeekTarget } from "./seek";

/**
 * The seek's target for external MIDI playback.
 * The tracker models the device here: a message external playback doesn't send (above the song's channels,
 * a SysEx the filter drops, a port select) never reaches it or the kept values.
 * It leaves out CC 84, CC 88 and the note stops, which belong to notes the seek doesn't send,
 * and uses the superseded skip to save messages on the MIDI cable.
 * At the end, every channel the file can send on gets CC 84 when all the parts that receive it want the same note:
 * the note of a pending CC 84 (the synthesizer clears it only when a note glides), or the last note of a part with
 * portamento on. A CC 84 reaches every receiving part, so it would make a part that wants no note, or another one,
 * glide.
 * The messages go out as `midiMessage` events.
 * Known limits:
 * - With several external devices on different ports, a reset on one port drops the other ports' kept values.
 * - A part on a device port no port of the file addresses doesn't get CC 84, the file can't send there.
 * - A channel whose receiving parts want different notes, or where some want none, gets no CC 84. A part with Rx OFF
 *   gets none.
 * - The last note goes out as CC 84 only when portamento is on at the seek point, so a CC 65 turned on after the
 *   seek point doesn't glide from a note before it.
 * - Real devices may use up a CC 84 on any next note, glide or not. The seek follows the synthesizer's rule.
 * @internal
 */
export function externalSeekTarget(this: SpessaSynthSequencer): SeekTarget {
    const send = (message: number[], port: number) =>
        this.callEvent("midiMessage", {
            message,
            time: this.synth.currentTime,
            port
        });
    return {
        keepsOneShots: false,
        flushesBeforeEveryMessage: false,
        sendPort: (event, trackIndex, analyzed) =>
            event.statusByte >= 0x80
                ? this.externalSendPort(event, trackIndex, analyzed)
                : 0,
        sendAtOnce: (event, trackIndex, sendPort) => {
            if (event.statusByte >= 0x80)
                send(Array.from(event.toBytes()), sendPort);
            // A meta event is only reported
            else this.dispatchEvent(event, trackIndex);
        },
        sendKept: send,
        finish: (tracker) => {
            for (let channel = 0; channel < tracker.parts.length; channel++) {
                // The file can't send on a device port none of its ports addresses
                if (!tracker.channelHasFilePort(channel)) continue;
                const receivers = tracker.receiversOf(channel);
                let note = -1;
                for (const index of receivers) {
                    const part = tracker.parts[index];
                    // A pending CC 84, or the last note of a part with portamento on
                    const wanted =
                        part.portamentoForce ||
                        (part.portamentoNoteFromNote &&
                            part.controllers[MIDIControllers.portamentoOnOff] >=
                                8192)
                            ? part.portamentoNote
                            : -1;
                    // The parts need to want the same note, a CC 84 reaches all of them
                    if (
                        wanted < 0 ||
                        (index !== receivers[0] && wanted !== note)
                    ) {
                        note = -1;
                        break;
                    }
                    note = wanted;
                }
                // A damaged CC 84 (a value of 128 or more) can't be sent as one, the synthesizer keeps it as it is
                if (note < 0 || note > 0x7f) continue;
                send(
                    [
                        MIDIMessageTypes.controllerChange | (channel & 0x0f),
                        MIDIControllers.portamentoControl,
                        note
                    ],
                    channel >> 4
                );
            }
        }
    };
}
