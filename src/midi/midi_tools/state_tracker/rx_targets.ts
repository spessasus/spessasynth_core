import type { BasicMIDI } from "../../basic_midi";
import { MIDIMessageTypes } from "../../enums";
import { PortTracker } from "../port_tracker";
import { analyzeSysEx } from "../midi_utils";

/**
 * The channels each part could receive, from every receive channel message in the file.
 * Event order is ignored: a part counts if any of its messages, whenever it comes, could make it receive a channel.
 * The tracks are walked with their device ports and each SysEx is analyzed from its track's device port.
 * A GS Rx value is a channel on the part's own port, so only XG Rcv CHANNEL (relative to the sender's port)
 * can make a part receive another port's channel.
 * @param midi The file, with its ports already mapped.
 * @returns Per part (absolute channel) that gets an XG receive channel message, the absolute channels it could
 * receive (its own channel included).
 * @internal
 */
export function collectRxTargets(midi: BasicMIDI) {
    const targets = new Map<number, Set<number>>();
    for (const track of midi.tracks) {
        PortTracker.walkTrack(track, (e, port) => {
            if (
                e.statusByte !== MIDIMessageTypes.systemExclusive ||
                e.data[0] !== 0x43
            )
                return false;
            const devicePort = (midi.getPortOffset(port) ?? 0) / 16;
            const analyzed = analyzeSysEx(e.data, devicePort);
            for (const r of analyzed) {
                if (
                    r.type !== "Channel MIDI Param" ||
                    r.parameter !== "rxChannel" ||
                    r.channel < 0 ||
                    // OFF adds nothing
                    r.value < 0
                )
                    continue;
                let channels = targets.get(r.channel);
                if (!channels) {
                    channels = new Set([r.channel]);
                    targets.set(r.channel, channels);
                }
                // The analyzer reports the XG Rcv CHANNEL relative to the sender's port
                channels.add(r.value + devicePort * 16);
            }
            return false;
        });
    }
    return targets;
}
