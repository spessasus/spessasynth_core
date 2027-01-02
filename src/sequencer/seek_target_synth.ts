import { type MIDIController, MIDIMessageTypes } from "../midi/enums";
import type { SpessaSynthSequencer } from "./sequencer";
import type { SeekTarget } from "./seek";

/**
 * The seek's target for the synthesizer.
 * Every message reaches it like in playback (no send port filter, a SysEx from a port without the song's channels
 * too), through the playback dispatch. SysEx escapes don't, the synthesizer ignores them.
 * It keeps CC 88 and the note stops as values and gets CC 84 in file order, because it writes every controller
 * into its table. Everything kept goes out before every MIDI message sent at once: the superseded skip would trust
 * the tracker's part guesses, and the synthesizer has no limit on how many messages it takes.
 * At the end, each part's note state is set directly (MIDIChannel.setNoteState), the seek sends no notes.
 * @internal
 */
export function synthSeekTarget(this: SpessaSynthSequencer): SeekTarget {
    return {
        keepsOneShots: true,
        flushesBeforeEveryMessage: true,
        // A SysEx goes out from its track's device port, like in playback
        sendPort: (event, trackIndex) =>
            event.statusByte === MIDIMessageTypes.systemExclusiveEscape
                ? -1
                : this.ports!.devicePort(trackIndex),
        sendAtOnce: (event, trackIndex) =>
            this.dispatchEvent(event, trackIndex),
        sendKept: (message, port) => {
            const status = message[0];
            if (status === MIDIMessageTypes.systemExclusive) {
                this.synth.systemExclusive(message.slice(1), { port });
                return;
            }
            const channel = port * 16 + (status & 0x0f);
            switch (status & 0xf0) {
                case MIDIMessageTypes.controllerChange: {
                    this.synth.controllerChange(
                        channel,
                        message[1] as MIDIController,
                        message[2]
                    );
                    break;
                }

                case MIDIMessageTypes.pitchWheel: {
                    this.synth.pitchWheel(
                        channel,
                        (message[2] << 7) | message[1]
                    );
                    break;
                }

                case MIDIMessageTypes.channelPressure: {
                    this.synth.channelPressure(channel, message[1]);
                    break;
                }

                case MIDIMessageTypes.polyPressure: {
                    this.synth.polyPressure(channel, message[1], message[2]);
                    break;
                }
            }
        },
        // Set on each part (the tracker's parts follow Rx like the synthesizer's), after the CC 84 of the file set it too.
        // Held keys aren't restored: after a seek no key counts as held
        finish: (tracker) => {
            for (const part of tracker.parts)
                this.synth.midiChannels[part.channel]?.setNoteState(
                    part.portamentoNote,
                    part.portamentoForce,
                    part.lastMonoNote,
                    part.lastMonoVelocity
                );
        }
    };
}
