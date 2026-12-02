import type { BasicMIDI } from "../basic_midi";
import type { MIDIMessage } from "../midi_message";
import type { MIDITrack } from "../midi_track";
import { MIDIMessageTypes } from "../enums";
import type * as AnalyzedMessage from "./analyzed_message";
import type { SysExAcceptedArray } from "../types";
import { analyzeSysEx } from "./midi_utils";

/**
 * Follows the MIDI port of every track and resolves the channel offset of its events, the same way everywhere
 * (sequencer playback and seeking, the MIDI editor, the RMIDI writer and the used programs scan).
 * Every track starts on {@link MIDITrack.port}, the last MIDI Port event at the tick of its first one.
 * The offsets come from {@link BasicMIDI.getPortOffset}: every port the file names is a device port.
 * @internal
 */
export class PortTracker {
    private readonly midi;
    private ports;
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
        this.playedDevicePorts = PortTracker.playedDevicePortsOf(midi);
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
        return port !== undefined && port <= 0x7f ? port : undefined;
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
     * The device ports where a file plays notes, in order.
     * @param midi The file.
     */
    private static playedDevicePortsOf(midi: BasicMIDI) {
        const ports = [...new Set([...midi.usedChannels].map((c) => c >> 4))];
        ports.sort((a, b) => a - b);
        return ports;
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
        this.ports = this.midi.tracks.map((t) => t.port);
        this.playedDevicePorts = PortTracker.playedDevicePortsOf(this.midi);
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
                    "channel" in r ||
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
