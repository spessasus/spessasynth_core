import type { BasicMIDI } from "../basic_midi";
import type { MIDIMessage } from "../midi_message";
import { SpessaLog } from "../../utils/loggin";
import { insertOnPort } from "./port_tracker";
import type { PortTracker, PortWrap } from "./port_tracker";
import type { MIDIStateTracker } from "./state_tracker/midi_state_tracker";

/**
 * The place the messages for one part go into: the written stream with its trackers.
 * The RMIDI writer and the MIDI editor each implement it over their own walk.
 * @internal
 */
export interface PartPlacer {
    /**
     * The file whose tracks the messages go into.
     */
    readonly midi: BasicMIDI;
    /**
     * The tracker that has the written stream up to the insert point.
     */
    readonly output: MIDIStateTracker;
    /**
     * The ports of the written stream, following {@link output}.
     */
    readonly ports: PortTracker;
    /**
     * Inserts events into a track in order and feeds them to the output tracker.
     * @param track The track.
     * @param index Where the first event goes.
     * @param events The events.
     * @param port The port the events are for when they sit between MIDI Port events, undefined for the track's port.
     */
    insert(
        track: number,
        index: number,
        events: MIDIMessage[],
        port?: number
    ): void;
    /**
     * Deletes the event at an index of a track. Only the closing MIDI Port event of the last wrap, right before the
     * insert point.
     * @param track The track.
     * @param index The index.
     */
    remove(track: number, index: number): void;
    /**
     * The last wrap of MIDI Port events that went in, so the next one for the same port can join it.
     */
    lastWrap: PortWrap | undefined;
    /**
     * If MIDI Port events can go into a track without changing the file's port routing, like `canInsertOnPort`.
     * The MIDI editor keeps counts per track for it instead of scanning the track at every placement.
     * @param track The track.
     */
    canWrap(track: number): boolean;
}

/**
 * The ways a message for one part can be written. Each one builds the messages on request.
 * @internal
 */
export interface PartForms {
    /**
     * The message as channel messages, used only on a channel that only the part receives.
     * @param midiChannel The channel (0-15) on the port the messages go on.
     * @param ticks The tick time.
     */
    channel?: (midiChannel: number, ticks: number) => MIDIMessage[];
    /**
     * The message as part System Exclusives.
     * @param devicePort The device port the messages are sent from.
     * @param ticks The tick time.
     * @returns The messages, or undefined if that port can't address the part.
     */
    sysEx: (devicePort: number, ticks: number) => MIDIMessage[] | undefined;
    /**
     * The message as channel messages on a channel that other parts receive too, the last resort for a message that
     * has no part System Exclusive. It warns once per part and {@link parameter}.
     * @param midiChannel The channel (0-15) on the port the messages go on.
     * @param ticks The tick time.
     */
    shared?: (midiChannel: number, ticks: number) => MIDIMessage[];
    /**
     * A name of what the message sets, for the warning of {@link shared}.
     */
    parameter?: string;
    /**
     * If the shared form is tried right after the channel form, before the System Exclusives, without the warning.
     */
    sharedFirst?: boolean;
}

/**
 * Where {@link findPlaceForPart} found a place for a message for one part, put in by {@link putForPart}.
 * @internal
 */
export interface PartPlacement {
    /**
     * The messages.
     */
    readonly events: MIDIMessage[];
    /**
     * The port of the MIDI Port events around them, undefined for none.
     */
    readonly port?: number;
    /**
     * The warning of the shared form and its key, once per part and parameter.
     */
    readonly warning?: { readonly key: string; readonly message: string };
}

// The warnings of the shared form that went out, so each part and parameter warns once per placer
const sharedWarnings = new WeakMap<PartPlacer, Set<string>>();

/**
 * Finds a way to put a message for one part into a track that reaches that part alone, without putting it in.
 * The output tracker of the placer decides how, it has the written stream up to the place. In this order:
 * on a channel of the track's port that only the part receives (the channel form),
 * as part System Exclusives from the track's port,
 * between two MIDI Port events for another port the file names, on such a channel, otherwise as part
 * System Exclusives from a port that addresses the part (its own device port first),
 * and last as the shared form on a channel of the track's port that the part receives
 * (right after the channel form with {@link PartForms.sharedFirst}).
 *
 * Limits, where nothing can carry the message and the caller has to wait for a later event:
 * - A message that needs MIDI Port events waits on a track with notes and no MIDI Port event at all, as its first
 *   port event would change the ports `BasicMIDI` gives the tracks without one. It needs them when the track's port
 *   can't address the part, like a GS layer on a part of port C or D in a file that routes its ports by track name
 *   (XG part System Exclusives reach every part of the port's group of 4 ports).
 * - A GS part on a device port that no port of the file names (only RX PORT reaches it) has no message of its own
 *   when no named port addresses it with part System Exclusives and another part receives its channel too.
 *   When no notes play on a named port, every port shares the first 16 channels, so no MIDI Port event can reach
 *   such a part either.
 * @param placer The written stream.
 * @param part The part.
 * @param forms The ways to write the message.
 * @param track The track the messages go into.
 * @param ticks The tick time of the messages.
 * @returns The place, or undefined if nothing can carry the message there.
 * @internal
 */
export function findPlaceForPart(
    placer: PartPlacer,
    part: number,
    forms: PartForms,
    track: number,
    ticks: number
) {
    const { midi, output, ports } = placer;
    const offset = ports.offset(track);
    const sole = output.soleChannelOf(part);
    if (
        sole !== undefined &&
        offset !== undefined &&
        sole >= offset &&
        sole < offset + 16
    ) {
        const events = forms.channel?.(sole - offset, ticks);
        if (events) return { events };
    }
    if (forms.sharedFirst && forms.shared && offset !== undefined) {
        const channel = receivedChannel(output, part, offset);
        if (channel !== undefined)
            return { events: forms.shared(channel, ticks) };
    }
    const events = forms.sysEx(ports.devicePort(track), ticks);
    if (events) return { events };
    // Another port of the file. A channel that only the part receives always has one (soleChannelOf checks it)
    if (placer.canWrap(track)) {
        if (sole !== undefined && forms.channel) {
            const port = ports.portWithOffset(sole & ~0x0f);
            if (port !== undefined)
                return { events: forms.channel(sole & 0x0f, ticks), port };
        }
        // A message without a channel form goes as part System Exclusives, also when the part has a channel of its own
        const devicePorts = [part >> 4];
        const highest = Math.max(...midi.portChannelOffsetMap) / 16;
        for (let d = 0; d <= highest; d++)
            if (d !== part >> 4) devicePorts.push(d);
        for (const devicePort of devicePorts) {
            const port = ports.portWithOffset(devicePort * 16);
            if (port === undefined) continue;
            const wrapped = forms.sysEx(devicePort, ticks);
            if (wrapped) return { events: wrapped, port };
        }
    }
    if (forms.sharedFirst || !forms.shared || offset === undefined)
        return undefined;
    const channel = receivedChannel(output, part, offset);
    if (channel === undefined) return undefined;
    // The channel messages reach the other parts of the channel too
    return {
        events: forms.shared(channel, ticks),
        warning: {
            key: `${part}:${forms.parameter ?? ""}`,
            message:
                `Part ${part} shares channel ${offset + channel} with other parts and has no message of its own` +
                `${forms.parameter ? ` for ${forms.parameter}` : ""}, so the other parts get it too.`
        }
    };
}

/**
 * The channel of a port that a part receives, for the shared form.
 * @param output The output tracker.
 * @param part The part.
 * @param offset The channel offset of the port.
 * @returns The channel (0-15) on the port, or undefined if the part receives none of them.
 */
function receivedChannel(
    output: MIDIStateTracker,
    part: number,
    offset: number
) {
    for (let channel = 0; channel < 16; channel++)
        if (output.receiversOf(offset + channel).includes(part)) return channel;
    return undefined;
}

/**
 * Puts a message for one part that {@link findPlaceForPart} found a place for into a track, right at an index of it.
 * @param placer The written stream.
 * @param placement The place.
 * @param track The track the messages go into.
 * @param index Where in the track the messages go.
 * @throws Error if the MIDI Port events can't go into the track, which the place already checked.
 * @internal
 */
export function putForPart(
    placer: PartPlacer,
    placement: PartPlacement,
    track: number,
    index: number
) {
    const { events, port, warning } = placement;
    if (warning) {
        let warned = sharedWarnings.get(placer);
        if (!warned) {
            warned = new Set<string>();
            sharedWarnings.set(placer, warned);
        }
        if (!warned.has(warning.key)) {
            warned.add(warning.key);
            SpessaLog.warn(warning.message);
        }
    }
    if (port === undefined) {
        placer.insert(track, index, events);
        return;
    }
    const wrap = insertOnPort(
        placer.midi.tracks[track].events,
        index,
        port,
        placer.ports.port(track),
        events,
        placer.lastWrap,
        (i, inserted, insertedPort) => {
            placer.insert(track, i, inserted, insertedPort);
        },
        (i) => {
            placer.remove(track, i);
        }
    );
    if (!wrap)
        throw new Error(
            "The MIDI Port events of a part's message can't go into the track."
        );
    placer.lastWrap = wrap;
}

/**
 * Puts a message for one part into a track, right at an index of it, in a way that reaches that part alone
 * (see {@link findPlaceForPart}).
 * @param placer The written stream.
 * @param part The part.
 * @param forms The ways to write the message.
 * @param track The track the messages go into.
 * @param index Where in the track the messages go.
 * @param ticks The tick time of the messages.
 * @returns False if nothing can carry the message there.
 * @internal
 */
export function placeForPart(
    placer: PartPlacer,
    part: number,
    forms: PartForms,
    track: number,
    index: number,
    ticks: number
) {
    const placement = findPlaceForPart(placer, part, forms, track, ticks);
    if (!placement) return false;
    putForPart(placer, placement, track, index);
    return true;
}
