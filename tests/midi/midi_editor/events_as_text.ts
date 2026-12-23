import {
    type BasicMIDI,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils
} from "../../../src";
import { arrayToHexString } from "../../../src/utils/other";

const nameOf = (names: Record<string, number>, value: number) =>
    Object.keys(names).find((name) => names[name] === value) ??
    `0x${value.toString(16)}`;

/**
 * Writes the events of a MIDI file as text, one line for each. A line starts with the tick of the event.
 * @param midi The MIDI file.
 */
export function eventsAsText(midi: BasicMIDI) {
    const lines = [`MIDI: ${midi.getName()}`];
    for (const [i, track] of midi.tracks.entries()) {
        lines.push(
            `  Track ${i}: ${track.name}, events: ${track.events.length}`
        );
        for (const { ticks, statusByte, data } of track.events) {
            const isVoiceMessage = statusByte >= 0x80 && statusByte < 0xf0;
            const status = isVoiceMessage ? statusByte & 0xf0 : statusByte;
            const channel = statusByte & 0xf;
            const name = nameOf(MIDIMessageTypes, status);
            switch (status) {
                case MIDIMessageTypes.controllerChange: {
                    lines.push(
                        `    ${ticks} Controller change on ${channel} ${nameOf(MIDIControllers, data[0])} ${data[1]}`
                    );
                    break;
                }

                case MIDIMessageTypes.systemExclusive: {
                    for (const message of MIDIUtils.analyzeSysEx(data)) {
                        const values = Object.entries(message)
                            .map(([key, value]) => `${key}: ${value}`)
                            .join(", ");
                        lines.push(`    ${ticks} System Exclusive ${values}`);
                    }
                    break;
                }

                case MIDIMessageTypes.text:
                case MIDIMessageTypes.trackName:
                case MIDIMessageTypes.lyric:
                case MIDIMessageTypes.copyright: {
                    const text = new TextDecoder().decode(data);
                    lines.push(`    ${ticks} ${name}: ${JSON.stringify(text)}`);
                    break;
                }

                default: {
                    lines.push(
                        `    ${ticks} ${name}${isVoiceMessage ? ` on ${channel}` : ""}: ${arrayToHexString(data)}`
                    );
                }
            }
        }
    }
    return lines.join("\n");
}
