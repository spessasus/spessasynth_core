import type { BasicMIDI } from "../../basic_midi";
import { MIDIMessageTypes } from "../../enums";

/**
 * Finds where an inserted reset or setup goes on a track (the first one unless given):
 * after everything before the tick and the meta events at it,
 * so it comes before the first voice message or SysEx at that tick and the track stays sorted.
 * @param midi The file being edited.
 * @param ticks The tick of the inserted events.
 * @param track The track to insert on.
 * @returns The index to insert at.
 */
export function trackIndexAt(midi: BasicMIDI, ticks: number, track = 0) {
    const events = midi.tracks[track].events;
    let index = 0;
    while (
        index < events.length &&
        (events[index].ticks < ticks ||
            (events[index].ticks === ticks &&
                events[index].statusByte < MIDIMessageTypes.noteOff))
    )
        index++;
    return index;
}
