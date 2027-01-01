import type { BasicMIDI } from "../../basic_midi";
import { MIDIMessageTypes } from "../../enums";
import { PortTracker } from "../port_tracker";
import { analyzeSysEx } from "../../messages/midi_utils";

interface PartRx {
    /**
     * The ports the part may listen to (GS CHANNEL MSG RX PORT), its own port added at the end.
     */
    listenPorts: Set<number>;
    /**
     * The channel numbers the part may receive on a listen port.
     */
    relative: Set<number>;
    /**
     * The absolute channels from XG Rcv CHANNEL.
     */
    absolute: Set<number>;
}

/**
 * The channels each part could receive, from every receive channel message in the file.
 * Event order is ignored: a part counts if any of its messages, whenever it comes, could make it receive a channel.
 * The tracks are walked with their device ports and each SysEx is analyzed from its track's device port.
 * A part listens to its own port and to every port RX PORT sends it. On each of them it may receive its default
 * channel number, every GS Rx value and every XG Rcv CHANNEL value (modulo 16), and the XG value as an absolute
 * channel too (RX PORT can follow an XG Rcv CHANNEL).
 * @param midi The file, with its ports already mapped.
 * @returns Per part that gets a receive channel or RX PORT message (OFF included), the absolute channels
 * it could receive (its own channel included). An empty map means every part receives its own channel all song.
 * @internal
 */
export function collectRxTargets(midi: BasicMIDI) {
    const parts = new Map<number, PartRx>();
    for (const track of midi.tracks) {
        PortTracker.walkTrack(track, (e, port) => {
            if (
                e.statusByte !== MIDIMessageTypes.systemExclusive ||
                (e.data[0] !== 0x41 && e.data[0] !== 0x43)
            )
                return false;
            const devicePort = (midi.getPortOffset(port) ?? 0) / 16;
            const analyzed = analyzeSysEx(e.data, devicePort);
            for (const r of analyzed) {
                if (
                    r.type !== "Channel MIDI Param" ||
                    !("part" in r) ||
                    (r.parameter !== "rxChannel" && r.parameter !== "rxPort") ||
                    r.part < 0
                )
                    continue;
                let rx = parts.get(r.part);
                if (!rx) {
                    rx = {
                        listenPorts: new Set(),
                        relative: new Set(),
                        absolute: new Set()
                    };
                    parts.set(r.part, rx);
                }
                // OFF adds no channel, but the part is listed: it stops receiving its own channel
                if (r.value < 0) continue;
                if (r.parameter === "rxPort") rx.listenPorts.add(r.value);
                else if (r.relative) rx.relative.add(r.value);
                else {
                    // XG gives the channel absolute
                    rx.absolute.add(r.value);
                    rx.relative.add(r.value % 16);
                }
            }
            return false;
        });
    }
    const targets = new Map<number, Set<number>>();
    for (const [part, rx] of parts) {
        rx.listenPorts.add(part >> 4);
        rx.relative.add(part % 16);
        const channels = new Set<number>(rx.absolute);
        for (const port of rx.listenPorts)
            for (const value of rx.relative) channels.add(port * 16 + value);
        targets.set(part, channels);
    }
    return targets;
}
