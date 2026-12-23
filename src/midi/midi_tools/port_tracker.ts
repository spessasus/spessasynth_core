import type { BasicMIDI } from "../basic_midi";
import { isNoteOn, MIDIMessage } from "../midi_message";
import type { MIDITrack } from "../midi_track";
import { MIDIMessageTypes } from "../enums";
import type * as AnalyzedMessage from "./analyzed_message";
import type { SysExAcceptedArray } from "../types";
import { analyzeSysEx } from "./midi_utils";
import { MAX_MIDI_PORT } from "../../synthesizer/audio_engine/synth_constants";

/**
 * A MIDI Port event.
 * @param ticks The MIDI ticks.
 * @param port The port.
 * @internal
 */
export const portEvent = (ticks: number, port: number) =>
    new MIDIMessage(ticks, MIDIMessageTypes.midiPort, new Uint8Array([port]));

/**
 * The port and the closing MIDI Port event of a wrap {@link insertOnPort} put in, so the next one can join it.
 * @internal
 */
export interface PortWrap {
    readonly port: number;
    readonly restore: MIDIMessage;
}

/**
 * If {@link insertOnPort} can put messages for another port into a track.
 * A track with notes and no port event at all gets its port from the file
 * (the lowest port with notes, or its track name). Its first port event would change how
 * `BasicMIDI` assigns the ports of the tracks without a port event, for the whole file.
 * @param events The events of the track.
 * @internal
 */
export function canInsertOnPort(events: readonly MIDIMessage[]) {
    return (
        events.some((e) => PortTracker.portOf(e) !== undefined) ||
        events.every((e) => !isNoteOn(e))
    );
}

/**
 * Inserts messages for another port into a track, used by the MIDI editor and the RMIDI writer.
 * They are written as `MIDI Port <port>`, the messages, `MIDI Port <trackPort>`, on the ticks of the messages,
 * so the track's port stays the same for everything else.
 * A wrap right after the previous one for the same port joins it, as nothing sits between them.
 * A joined wrap can span several ticks, the track is on the other port in between.
 * A wrap at the track's start tick is not joined across ticks, its restore must stay the last port event there.
 * That's fine as long as the caller only inserts around the event it is at, never inside an earlier wrap.
 * @param events The events of the track.
 * @param index Where the messages go.
 * @param port The port the messages are for.
 * @param trackPort The port of the track at the index.
 * @param messages The messages to insert, at least one.
 * @param last The previous wrap, so this one can join it.
 * @param insert Inserts events at an index of the track IN ORDER they are in the array,
 * with the port they are for (undefined for the track's port).
 * @param remove Deletes the event at an index of the track.
 * @returns The new wrap, or undefined if nothing was inserted because a port event would change the file's port routing
 * (see {@link canInsertOnPort}).
 * @internal
 */
export function insertOnPort(
    events: readonly MIDIMessage[],
    index: number,
    port: number,
    trackPort: number,
    messages: MIDIMessage[],
    last: PortWrap | undefined,
    insert: (index: number, events: MIDIMessage[], port?: number) => unknown,
    remove: (index: number) => unknown
) {
    const ticks = messages[0].ticks;
    // A track starts on the last MIDI Port event at the tick of its first one, the events before it included.
    // A wrap's port events share one tick and its restore comes last there, so the track keeps its start.
    // A join across ticks moves the restore to the new tick, so it never joins a wrap at the start tick
    const firstPort = events.findIndex(
        (e) => PortTracker.portOf(e) !== undefined
    );
    const joins =
        last?.port === port &&
        events[index - 1] === last.restore &&
        (last.restore.ticks === ticks ||
            last.restore.ticks !== events[firstPort]?.ticks);
    if (firstPort === -1 && !canInsertOnPort(events)) return undefined;
    const restore = portEvent(ticks, trackPort);
    let at = index;
    if (joins) {
        // The messages go in place of the old restore and a new one closes the wrap.
        // The old one could have earlier ticks and would sort before the messages
        remove(index - 1);
        at--;
    } else {
        const start = [portEvent(ticks, port)];
        // Without a port event before this one, the track would start on the wrapped port.
        // So the track's port goes first. That's safe for a track without notes, it plays nothing.
        if (firstPort === -1 || firstPort >= index)
            start.unshift(portEvent(ticks, trackPort));
        insert(at, start);
        at += start.length;
    }
    insert(at, messages, port);
    insert(at + messages.length, [restore]);
    return { port, restore };
}

/**
 * Follows the MIDI port of every track and resolves the channel offset of its events, the same way everywhere
 * (sequencer playback and seeking, the MIDI editor, the RMIDI writer and the used programs scan).
 * Every track starts on {@link MIDITrack.port}, the last MIDI Port event at the tick of its first one.
 * The offsets come from {@link BasicMIDI.getPortOffset}: every port the file names is a device port.
 * @internal
 */
export class PortTracker {
    private readonly midi;
    private readonly ports;
    /**
     * The device ports where the file plays notes, in order.
     */
    private playedDevicePorts;

    /**
     * @param midi The file whose tracks are followed.
     */
    public constructor(midi: BasicMIDI) {
        this.midi = midi;
        this.ports = midi.tracks.map((t) => t.port);
        this.playedDevicePorts = midi.playedDevicePorts;
    }

    /**
     * The port a MIDI Port event sets. Both kinds count: the standard `FF 21 pp`
     * and Yamaha's sequencer-specific `FF 7F 04 43 00 01 pp` (written by XGworks and the MU series players).
     * @param e The MIDI message.
     * @returns The port, or undefined for other messages, an empty event and a port above 127
     * (Yamaha's `FF` means no port).
     */
    public static portOf(e: MIDIMessage) {
        let port: number | undefined;
        if (e.statusByte === MIDIMessageTypes.midiPort) port = e.data[0];
        else if (PortTracker.isYamahaPortEvent(e)) port = e.data[3];
        return port !== undefined && port <= MAX_MIDI_PORT ? port : undefined;
    }

    /**
     * Walks a single track in order, following its port without tracking the other tracks.
     * @param track The track to walk.
     * @param callback Called for every event that is not a MIDI Port event, with the track's current port
     * (-1 if the track has no port). Return true to stop.
     * @returns The index of the event the callback stopped at, or -1.
     */
    public static walkTrack(
        track: MIDITrack,
        callback: (e: MIDIMessage, port: number) => boolean | undefined
    ) {
        let port = track.port;
        for (let i = 0; i < track.events.length; i++) {
            const e = track.events[i];
            if (PortTracker.isPortMessage(e)) {
                port = PortTracker.portOf(e) ?? port;
                continue;
            }
            if (callback(e, port)) return i;
        }
        return -1;
    }

    /**
     * Yamaha's port event: sequencer-specific with exactly the data `43 00 01 pp`.
     * @param e The MIDI message.
     */
    private static isYamahaPortEvent(e: MIDIMessage) {
        return (
            e.statusByte === MIDIMessageTypes.sequenceSpecific &&
            e.data.length === 4 &&
            e.data[0] === 0x43 &&
            e.data[1] === 0x00 &&
            e.data[2] === 0x01
        );
    }

    /**
     * A MIDI Port event of either kind, also when its value is ignored.
     * @param e The MIDI message.
     */
    private static isPortMessage(e: MIDIMessage) {
        return (
            e.statusByte === MIDIMessageTypes.midiPort ||
            PortTracker.isYamahaPortEvent(e)
        );
    }

    /**
     * Puts every track back on its starting port, like a fresh playback.
     * Follows the current tracks, so tracks added or removed since (and flushed) are handled.
     */
    public reset() {
        // In place, so the external seek (which resets once per seek through its state tracker) doesn't allocate
        const tracks = this.midi.tracks;
        this.ports.length = tracks.length;
        for (let i = 0; i < tracks.length; i++) this.ports[i] = tracks[i].port;
        this.playedDevicePorts = this.midi.playedDevicePorts;
    }

    /**
     * Handles a MIDI Port event, switching its track to the new port.
     * @param e The MIDI message.
     * @param track The track of the message.
     * @returns True if the message was a MIDI Port event of either kind (even one whose value is ignored),
     * the caller is done with it then.
     */
    public update(e: MIDIMessage, track: number) {
        if (!PortTracker.isPortMessage(e)) return false;
        const port = PortTracker.portOf(e);
        if (port !== undefined) this.ports[track] = port;
        return true;
    }

    /**
     * The current port of a track.
     * @param track The track number.
     */
    public port(track: number) {
        return this.ports[track];
    }

    /**
     * The device port of a track's current port.
     * A port the file never names (a port event added without a flush) routes to port A.
     * @param track The track number.
     */
    public devicePort(track: number) {
        return (this.midi.getPortOffset(this.port(track)) ?? 0) / 16;
    }

    /**
     * The channel offset of a track's current port.
     * @param track The track number.
     * @returns The offset, or undefined if the song has no channels there (the device port is at or above
     * {@link BasicMIDI.midiChannelCount} / 16), its voice messages go nowhere then.
     */
    public offset(track: number) {
        const offset = this.devicePort(track) * 16;
        return offset < this.midi.midiChannelCount ? offset : undefined;
    }

    /**
     * If no notes play on the track's current device port.
     * @param track The track number.
     */
    public isSilent(track: number) {
        return !this.playedDevicePorts.includes(this.devicePort(track));
    }

    /**
     * The device port external playback sends a track's SysEx on.
     * A global SysEx from a port where no notes play goes out on a played port that reads it the same way,
     * so a one-port song still reaches a single connected device (the group's played ports first, then the song's).
     * Every other message keeps its port: a part's address depends on it
     * and the meaning of an unrecognized message is unknown.
     * @param track The track number.
     * @param data The message data, without the F0 byte.
     * @param analyzed The message, analyzed from the track's device port.
     */
    public sysExSendPort(
        track: number,
        data: SysExAcceptedArray,
        analyzed: readonly AnalyzedMessage.SysEx[]
    ) {
        const devicePort = this.devicePort(track);
        if (
            !this.isSilent(track) ||
            analyzed.some(
                (r) =>
                    r.type === "Other With Data" ||
                    "part" in r ||
                    "devicePort" in r ||
                    ("parameter" in r && r.parameter === "partNumber")
            )
        )
            return devicePort;
        // Block B (GS 5x) means nothing from positions C and D, so the meaning is compared on each port
        const meaning = JSON.stringify(analyzed);
        const group = devicePort >> 2;
        const candidates = [
            ...this.playedDevicePorts.filter((p) => p >> 2 === group),
            ...this.playedDevicePorts.filter((p) => p >> 2 !== group)
        ];
        return (
            candidates.find(
                (p) => JSON.stringify(analyzeSysEx(data, p)) === meaning
            ) ?? devicePort
        );
    }

    /**
     * The port whose channels start at an offset, the inverse of {@link offset}.
     * @param offset The channel offset, a multiple of 16.
     * @returns The lowest port the file names that has the offset, or undefined if there is none.
     */
    public portWithOffset(offset: number) {
        const port = this.midi.portChannelOffsetMap.findIndex(
            (_, p) => this.midi.getPortOffset(p) === offset
        );
        return port === -1 ? undefined : port;
    }
}
