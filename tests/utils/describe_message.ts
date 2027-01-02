import { type BasicMIDI, MIDIMessageTypes } from "../../src";
import { GM_ON, GS_RESET, XG_ON } from "./midi_file";

export const hex = (bytes: ArrayLike<number>) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");

const RESETS = new Map([
    [hex(GM_ON), "GM on"],
    [hex(GS_RESET), "GS reset"],
    [hex(XG_ON), "XG on"]
]);

/**
 * Describes a MIDI message in short, such as `cc7 ch0=50`, `program ch9=25`, `gs 40 11 19 5a` or `GS reset`.
 * A note goes without its velocity (`note 60 ch0`).
 * A GS or XG message for the default device goes without its header, its checksum and the F7.
 * Everything else, such as a GS message with a wrong checksum, is given as its bytes.
 * @param message The status byte and the data bytes.
 */
export function describeMessage(message: number[]) {
    const [status, ...data] = message;
    if (status === 0xf0) {
        const text = hex(data);
        if (RESETS.has(text)) return RESETS.get(text)!;
        const [, gs] = /^41 10 42 12 (.+) .. f7$/.exec(text) ?? [];
        const checksum = data.slice(4, -1).reduce((sum, b) => sum + b, 0);
        if (gs && checksum % 128 === 0) return `gs ${gs}`;
        const [, xg] = /^43 10 4c (.+) f7$/.exec(text) ?? [];
        return xg ? `xg ${xg}` : `syx ${text}`;
    }
    const type = status >> 4;
    const channel = `ch${status & 0x0f}`;
    const [first, second] = data;
    const length = type === 0xc || type === 0xd ? 1 : 2;
    if (data.length !== length || data.some((b) => b > 127))
        return hex(message);
    switch (type) {
        case 0x8: {
            return `note off ${first} ${channel}`;
        }
        case 0x9: {
            return `note ${first} ${channel}`;
        }
        case 0xa: {
            return `poly pressure ${first} ${channel}=${second}`;
        }
        case 0xb: {
            return `cc${first} ${channel}=${second}`;
        }
        case 0xc: {
            return `program ${channel}=${first}`;
        }
        case 0xd: {
            return `pressure ${channel}=${first}`;
        }
        case 0xe: {
            return `pitch wheel ${channel}=${(second << 7) | first}`;
        }
        default: {
            return hex(message);
        }
    }
}

/**
 * Lists the events of a track as `480: cc7 ch0=50` and `480: port 1`.
 * Note offs and all other meta events are left out.
 */
export function eventsOf(midi: BasicMIDI, track: number) {
    const lines = new Array<string>();
    const { events } = midi.tracks[track];
    for (const { ticks, statusByte, data } of events) {
        if (statusByte === MIDIMessageTypes.midiPort)
            lines.push(`${ticks}: port ${data[0]}`);
        else if (statusByte >= 0x90 && statusByte <= 0xf0)
            lines.push(`${ticks}: ${describeMessage([statusByte, ...data])}`);
    }
    return lines;
}
