import { isNoteOn } from "../midi_message";
import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";
import { PortTracker } from "./port_tracker";
import { MIDIStateTracker } from "./state_tracker/midi_state_tracker";
import { collectRxTargets } from "./state_tracker/rx_targets";
import type { BasicMIDI } from "../basic_midi";
import type { Writable } from "../../utils/writable";
import type { MIDITrack } from "../midi_track";

/**
 * The port a track name gives: A<num> or PartA<num> is port 0, up to D<num> or PartD<num> for port 3.
 * @param name The track name.
 * @returns The port, or undefined if the name gives none.
 */
function portFromName(name: string) {
    for (const [port, letter] of ["A", "B", "C", "D"].entries())
        if (
            name.includes(`Part${letter}`) ||
            (name.startsWith(letter) && /^[A-D]\d/.test(name))
        )
            return port;
    return undefined;
}

/**
 * Maps the MIDI ports to device ports: finds each track's starting port, the channel offset of every port the
 * file names, the device ports where notes are sent, the used channels, the channels the file needs,
 * and if the file is multi-port.
 * See [the multi-port page](../../../docs/extra/about-multi-port.md) for the rules.
 * @returns The tick of the first note on with a velocity above 0, -1 if there is none.
 */
export function determinePorts(this: Writable<BasicMIDI>) {
    // Every track starts on the last port event at the tick of its first one, tracks without notes too.
    // Testcase: ABBA_-_The_Winner_Takes_It_All.mid (MuseScore writes the port event
    // After the channel setup it applies to, and puts setups for other ports on tracks without notes)
    // Testcase: poly1079.mid (a format 0 file sends the setup, then port 1 eleven times and port 0, all at tick 0)
    const namedPorts = new Set<number>();
    const tracks: Writable<MIDITrack>[] = this.tracks;
    for (const track of tracks) {
        track.port = -1;
        let startTicks = -1;
        for (const e of track.events) {
            const port = PortTracker.portOf(e);
            if (port === undefined) continue;
            namedPorts.add(port);
            if (startTicks === -1) startTicks = e.ticks;
            if (e.ticks === startTicks) track.port = port;
        }
    }

    // Tracks without a port event: the port names decide when every such track with notes has one.
    // Testcase: Y4002_01.MID, MU100DEMO.mid.
    // Unnamed tracks without notes don't count, KR.Palto47 puts the XG setup and the credits there
    // (Testcase: (XG2000EX)MA09_Necrofantasia(KR.Palto47).mid)
    const portLess = tracks.filter((t) => t.port === -1);
    const portLessWithNotes = portLess.filter((t) =>
        t.events.some((e) => isNoteOn(e))
    );
    // An edit that removes the notes of the only unnamed port-less track lets the names decide after the flush,
    // So the named tracks move to their ports. We keep the rule anyway, such files are rare and the names
    // Are then the only routing the file gives
    if (
        portLessWithNotes.length > 0 &&
        portLessWithNotes.every((t) => portFromName(t.name) !== undefined)
    ) {
        for (const track of portLess) {
            const port = portFromName(track.name);
            if (port === undefined) continue;
            track.port = port;
            namedPorts.add(port);
        }
    }

    // The ports where notes play, each track walked with its port changes
    const playedPorts = new Set<number>();
    for (const track of this.tracks) {
        if (track.port === -1) continue;
        PortTracker.walkTrack(track, (e, port) => {
            if (isNoteOn(e)) playedPorts.add(port);
            return false;
        });
    }

    const offsets = new Array<number>();
    if (playedPorts.size === 0) {
        // No note on a port the file names: the port numbers say nothing about routing,
        // So every port shares the first 16 channels (a setup track naming port 1 still reaches the notes)
        for (const track of tracks) if (track.port === -1) track.port = 0;
        namedPorts.add(0);
        for (const port of namedPorts) offsets[port] = 0;
    } else {
        // The other tracks without a port use the lowest port that plays notes
        const lowest = Math.min(...playedPorts);
        for (const track of tracks) if (track.port === -1) track.port = lowest;
        // A port is a device port: position = port & 3 in its group of 4 (port >> 2), where XG part numbers
        // And GS block addresses expect it. Whole empty groups are packed away: the groups with notes
        // Become device groups 0, 1, 2... in order, the groups named only by silent ports follow
        const groupsOf = (ports: Iterable<number>) => {
            const groups = [...new Set([...ports].map((p) => p >> 2))];
            groups.sort((a, b) => a - b);
            return groups;
        };
        const playedGroups = groupsOf(playedPorts);
        const silentGroups = groupsOf(namedPorts).filter(
            (g) => !playedGroups.includes(g)
        );
        const deviceGroups = [...playedGroups, ...silentGroups];
        for (const port of namedPorts)
            offsets[port] =
                (deviceGroups.indexOf(port >> 2) * 4 + (port & 3)) * 16;
    }
    // Turn the empty slots into 0
    this.portChannelOffsetMap =
        offsets.length === 0 ? [0] : Array.from(offsets, (o = 0) => o);
    this.namedPorts = namedPorts;

    // The channels that get notes, routed like the sequencer without Rx (the device ports are stored,
    // The timeline is not always copied)
    const noteChannels = new Set<number>();
    const song = this as BasicMIDI;
    const ports = new PortTracker(song);
    for (const { tr: track, ev } of this.timeline) {
        const e = this.tracks[track].events[ev];
        if (ports.update(e, track) || !isNoteOn(e)) continue;
        noteChannels.add(ports.devicePort(track) * 16 + (e.statusByte & 0xf));
    }
    const playedDevicePorts = [
        ...new Set([...noteChannels].map((c) => c >> 4))
    ];
    playedDevicePorts.sort((a, b) => a - b);
    this.playedDevicePorts = playedDevicePorts;
    this.isMultiPort = this.playedDevicePorts.length >= 2;

    // The channels the file needs: up to the highest device port where a part can play,
    // A silent port counts when a receive channel message makes one of its parts receive a channel with notes
    let highest = Math.max(0, ...this.playedDevicePorts);
    const rxTargets = collectRxTargets(song);
    for (const [part, channels] of rxTargets) {
        if (part >> 4 <= highest) continue;
        for (const c of channels)
            if (noteChannels.has(c)) {
                highest = part >> 4;
                break;
            }
    }
    this.midiChannelCount = (highest + 1) * 16;

    let firstNoteOn = -1;
    if (rxTargets.size === 0) {
        // Without an Rx or RX PORT message every part receives its own channel for the whole song
        // (a reset restores that), so the tracker would find the same channels. We skip it to save the time
        for (const { tr: track, ev } of this.timeline) {
            const e = this.tracks[track].events[ev];
            if (!isNoteOn(e)) continue;
            firstNoteOn = e.ticks;
            break;
        }
        this.usedParts = noteChannels;
    } else {
        // The parts that get notes and the first note on, followed like the synthesizer plays the file
        // (Rx and RX PORT included, a note counts for every part that receives it)
        const usedParts = new Set<number>();
        const tracker = new MIDIStateTracker(song);
        for (const { tr: track, ev } of this.timeline) {
            const e = this.tracks[track].events[ev];
            const result = tracker.process(e, track);
            if (result.receivers.length === 0 || !isNoteOn(e)) continue;
            for (const part of result.receivers) usedParts.add(part);
            if (firstNoteOn === -1) firstNoteOn = e.ticks;
        }
        this.usedParts = usedParts;
    }
    if (this.isMultiPort)
        SpessaLog.info(`%cMIDI Ports detected!`, ConsoleColors.recognized);
    else
        SpessaLog.info(
            `%cNo additional MIDI Ports detected.`,
            ConsoleColors.info
        );
    return firstNoteOn;
}
