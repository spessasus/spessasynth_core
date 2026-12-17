import type { BasicMIDI } from "../../basic_midi";
import type { MIDIMessage } from "../../midi_message";
import type { MIDISystem } from "../../../soundbank/types";
import type {
    MIDIPatch,
    MIDIPatchFull
} from "../../../soundbank/basic_soundbank/midi_patch";
import type * as AnalyzedMessage from "../analyzed_message";
import { MIDIMessageTypes } from "../../enums";
import { PortTracker } from "../port_tracker";
import { fillWithDefaults } from "../../../utils/fill_with_defaults";
import { DEFAULT_SYNTH_MODE } from "../../../synthesizer/audio_engine/synth_constants";
import { buildReceiveTable } from "./receive_rules";
import { drumSetupReaches } from "./part_rules";
import type { SysExAction } from "./system_rules";
import { TrackedPart } from "./tracked_part";
import { PART_PARAMETER_COUNT } from "./part_parameters";
import {
    controllerChange,
    dataEntry,
    noteOff,
    noteOn,
    programChange,
    voiceMessage
} from "./tracker_channel";
import { systemExclusive } from "./tracker_sysex";
import {
    resetPart,
    resetRP15,
    resetSystem,
    setDrums,
    setPartMode
} from "./tracker_reset";

/**
 * The options of {@link MIDIStateTracker}.
 * @internal
 */
export interface MIDIStateTrackerOptions {
    /**
     * The system the song starts in, the synthesizer's default is GS.
     */
    system: MIDISystem;
    /**
     * The device ID of the synthesizer, -1 accepts every ID.
     */
    deviceID: number;
    /**
     * Maps the system a reset selects, and the starting system, to the system the tracker switches to.
     */
    replaceSystem?: (system: MIDISystem) => MIDISystem;
    /**
     * Picks the sound bank's preset for a patch (never a user drum set), or undefined when there is none.
     * The tracker calls it in every program change it applies, resets and part mode changes included.
     * Without it every patch has a preset and the drum flag is decided from the patch alone,
     * see {@link MIDIStateTracker}.
     */
    getPreset?: (
        patch: Readonly<MIDIPatch>,
        system: MIDISystem,
        channel10: boolean
    ) => Readonly<MIDIPatchFull> | undefined;
    /**
     * A port tracker of the same file to share, so the ports are followed once.
     * The tracker then owns it: {@link MIDIStateTracker.reset} resets it and {@link MIDIStateTracker.process}
     * updates it on every MIDI Port event, so the owner must not do either while the tracker drives it.
     * Without it the tracker creates its own.
     */
    ports?: PortTracker;
    /**
     * The parts whose receive channel is locked, with the absolute channel they receive (-1 is OFF),
     * like a synthesizer part with `lockMIDIParameter("rxChannel")`.
     * The part starts on that channel and keeps it: its Rx CHANNEL and RX PORT messages are ignored
     * and a reset keeps the channel and the port.
     */
    lockedRx?: ReadonlyMap<number, number>;
}

/**
 * The default options of {@link MIDIStateTracker}.
 * @internal
 */
export const DEFAULT_MIDI_STATE_TRACKER_OPTIONS: MIDIStateTrackerOptions = {
    system: DEFAULT_SYNTH_MODE,
    deviceID: -1,
    replaceSystem: undefined,
    getPreset: undefined,
    ports: undefined,
    lockedRx: undefined
};

/**
 * What kind of event the tracker processed: a voice message, a System Exclusive, a MIDI Port event
 * or anything else. A system reset event (FF) is anything else, the sequencer ignores it.
 * @internal
 */
export type TrackerEventKind = "voice" | "sysex" | "port" | "other";

/**
 * What {@link MIDIStateTracker.process} found out about an event. The tracker reuses the object for every event.
 * @internal
 */
export interface TrackerResult {
    /**
     * The kind of the event.
     */
    kind: TrackerEventKind;
    /**
     * A voice message: its absolute channel (the device port's offset plus the channel),
     * -1 when it is dropped (a port at or above the song's channels). -1 for everything else.
     */
    channel: number;
    /**
     * A voice message: the parts that receive it, empty when it is dropped or no part listens to its channel.
     * The list is never changed after it is returned (every rebuild of the receive table makes new lists),
     * so a consumer may keep it.
     */
    receivers: readonly number[];
    /**
     * A System Exclusive: the parts its applied entries reached, a drum setup reaches every part that uses its map.
     */
    parts: readonly number[];
    /**
     * A System Exclusive: the parts a part mode (drum map) entry made select a preset again,
     * through the program change of the part mode sequence.
     */
    partModeParts: readonly number[];
    /**
     * A System Exclusive: what the synthesizer does with it (before the system replacement).
     * Undefined for everything else.
     */
    sysExAction: SysExAction | undefined;
    /**
     * A System Exclusive: the analyzer's entries, empty when it is ignored.
     */
    analyzed: readonly AnalyzedMessage.SysEx[];
    /**
     * The part parameters the event wrote, each as `part * PART_PARAMETER_COUNT + parameter`
     * (see part_parameters.ts). A controller the event wrote is reported even with the same value,
     * a channel MIDI parameter from a SysEx or an RPN is reported even when the tracker doesn't follow its value.
     * Every program change writes the program, and the drum map when it switches the XG drum setup.
     */
    written: readonly number[];
    /**
     * If a System Exclusive changed the routing: Rx, RX PORT, a part mode (drum map) message, the EFX assign,
     * the GS insertion type and control sources, or the XG insertion and variation part numbers and connection.
     * A drum flag a program change or bank select switches is not counted, those keep their place in any replay.
     */
    routingChanged: boolean;
}

const NO_PARTS: readonly number[] = [];
const NO_ENTRIES: readonly AnalyzedMessage.SysEx[] = [];

/**
 * Follows a MIDI file event by event the way the synthesizer does, without the synthesizer.
 * It keeps a light state per part (below the song's channel count) and a few global values.
 * Every value it sets comes from the shared state rules and the SysEx analyzer, the reset and part mode
 * sequences mirror the order of the synthesizer's calls.
 * The caller walks the file and passes every event to {@link process}, events it inserts included.
 * It follows Rx CHANNEL and RX PORT like the synthesizer, a part can receive another channel than its own
 * and several parts can receive the same channel.
 * The parts are fixed when the tracker is created: after a flush that changes the song's channel count
 * (or its port map), create a new tracker.
 *
 * Limits (the tracker follows the synthesizer's defaults with a fixed sound bank):
 * - Host settings and locks are not known: muted channels, the black MIDI voice filter, presetLock and the
 *   other locks, nrpnParamLock, the custom vibrato and the system key shift parameters.
 *   Only a locked receive channel can be given (see {@link MIDIStateTrackerOptions.lockedRx}).
 * - Drum setups are not tracked, so a drum key with rxNoteOn off still sets the portamento note.
 * - MIDI Tuning Standard tunings are not tracked, a tuned note sets the portamento note by its own key.
 * - A sound bank loaded in the middle of a song is not known, the preset lookup is fixed.
 * - Without a preset lookup every patch has a preset, and the drum flag is decided from the patch alone
 *   (requestsDrums, the requests the preset lookup falls back to drums for).
 *   A GS drum patch on program 64 or 65 selects a user drum set unless bank LSB is 1.
 * @internal
 */
export class MIDIStateTracker {
    /**
     * The parts, as many as the song's channel count.
     */
    public readonly parts;
    /**
     * The current MIDI system.
     */
    public system: MIDISystem = DEFAULT_SYNTH_MODE;
    /**
     * The master key shift in semitones.
     */
    public masterKeyShift = 0;
    /**
     * @internal
     */
    protected readonly options: MIDIStateTrackerOptions;
    /**
     * @internal
     */
    protected readonly ports;
    /**
     * The receive table: which parts receive each absolute channel.
     * @internal
     */
    protected readonly receiveTable = new Array<number[]>();
    /**
     * If the receive table must be rebuilt before it is read (after a receive channel changed).
     * @internal
     */
    protected receiversDirty = true;
    /**
     * The result of the last event.
     * @internal
     */
    protected readonly result: TrackerResult = {
        kind: "other",
        channel: -1,
        receivers: NO_PARTS,
        parts: NO_PARTS,
        partModeParts: NO_PARTS,
        sysExAction: undefined,
        analyzed: NO_ENTRIES,
        written: NO_PARTS,
        routingChanged: false
    };
    /**
     * The parts the current System Exclusive reached.
     * @internal
     */
    protected readonly reachedParts = new Array<number>();
    /**
     * The parts a part mode entry of the current System Exclusive made select a preset again.
     * @internal
     */
    protected readonly partModeParts = new Array<number>();
    /**
     * The part parameters the current event wrote, see {@link TrackerResult.written}.
     * @internal
     */
    protected readonly writtenParameters = new Array<number>();
    /**
     * If writes are noted: only inside {@link process}, the writes of {@link reset} have no event.
     * @internal
     */
    protected notingWrites = false;
    /**
     * Mirrors MIDIChannel.controllerChange.
     * @internal
     */
    protected readonly controllerChange = controllerChange.bind(this);
    /**
     * Mirrors dataEntry of the synthesizer channel.
     * @internal
     */
    protected readonly dataEntry = dataEntry.bind(this);
    /**
     * Mirrors MIDIChannel.programChange.
     * @internal
     */
    protected readonly programChange = programChange.bind(this);
    /**
     * Mirrors the bookkeeping of MIDIChannel.noteOn.
     * @internal
     */
    protected readonly noteOn = noteOn.bind(this);
    /**
     * Mirrors the mono mode bookkeeping of MIDIChannel.noteOff.
     * @internal
     */
    protected readonly noteOff = noteOff.bind(this);
    /**
     * Routes a voice message to its receiving parts.
     * @internal
     */
    protected readonly voiceMessage = voiceMessage.bind(this);
    /**
     * Decides and applies a System Exclusive.
     * @internal
     */
    protected readonly systemExclusive = systemExclusive.bind(this);
    /**
     * Mirrors SpessaSynthProcessor.reset.
     * @internal
     */
    protected readonly resetSystem = resetSystem.bind(this);
    /**
     * Mirrors the channel reset (resetChannelInternal).
     * @internal
     */
    protected readonly resetPart = resetPart.bind(this);
    /**
     * Mirrors resetRP15.
     * @internal
     */
    protected readonly resetRP15 = resetRP15.bind(this);
    /**
     * Mirrors MIDIChannel.setDrums.
     * @internal
     */
    protected readonly setDrums = setDrums.bind(this);
    /**
     * Mirrors MIDIChannel.setPartMode.
     * @internal
     */
    protected readonly setPartMode = setPartMode.bind(this);
    /**
     * Every part index, the list the receive table is built from.
     */
    private readonly partIndexes;
    private readonly rxChannelOf = (part: number) => this.parts[part].rxChannel;

    /**
     * Creates a tracker at the start of the song.
     * @param midi The file to follow. Its port map and channel count must be up to date.
     * @param options The options.
     */
    public constructor(
        midi: BasicMIDI,
        options: Partial<MIDIStateTrackerOptions> = {}
    ) {
        this.options = fillWithDefaults(
            options,
            DEFAULT_MIDI_STATE_TRACKER_OPTIONS
        );
        this.ports = this.options.ports ?? new PortTracker(midi);
        const count = midi.midiChannelCount;
        this.parts = Array.from(
            { length: count },
            (_, i) => new TrackedPart(i)
        );
        this.partIndexes = Array.from({ length: count }, (_, i) => i);
        this.reset();
    }

    /**
     * Goes back to the start of the song: the starting system (replaced), every part reset like a fresh synthesizer,
     * every track on its starting port.
     */
    public reset() {
        this.notingWrites = false;
        this.writtenParameters.length = 0;
        this.ports.reset();
        for (const part of this.parts) part.initialize();
        // A locked part gets its channel like the synth sets the value and then locks it.
        // The port is the one of that channel, which is what writing the lock leaves the part on
        const locked = this.options.lockedRx ?? new Map<number, number>();
        for (const [index, rx] of locked) {
            const part = this.parts[index];
            if (!part) continue;
            part.rxChannel = rx;
            if (rx >= 0) part.rxPort = rx >> 4;
        }
        // The parts start over on their own channels, whatever the table held before
        this.receiversDirty = true;
        this.resetSystem(this.replace(this.options.system));
    }

    /**
     * Processes the next event in output order.
     * @param event The event.
     * @param track The index of its track.
     * @param analyzed A System Exclusive already analyzed from the track's device port, analyzed here when not given.
     * @returns What the event did. The object is reused for the next event.
     */
    public process(
        event: MIDIMessage,
        track: number,
        analyzed?: readonly AnalyzedMessage.SysEx[]
    ) {
        const result = this.result;
        result.channel = -1;
        result.receivers = NO_PARTS;
        result.parts = NO_PARTS;
        result.partModeParts = NO_PARTS;
        result.sysExAction = undefined;
        result.analyzed = NO_ENTRIES;
        result.routingChanged = false;
        this.writtenParameters.length = 0;
        this.notingWrites = true;
        result.written = this.writtenParameters;
        const status = event.statusByte;
        if (status >= 0x80 && status < MIDIMessageTypes.systemExclusive) {
            result.kind = "voice";
            this.voiceMessage(event, track);
            return result;
        }
        if (status === MIDIMessageTypes.systemExclusive) {
            result.kind = "sysex";
            this.reachedParts.length = 0;
            result.parts = this.reachedParts;
            this.partModeParts.length = 0;
            result.partModeParts = this.partModeParts;
            this.systemExclusive(event.data, track, analyzed);
            return result;
        }
        if (this.ports.update(event, track)) {
            result.kind = "port";
            return result;
        }
        result.kind = "other";
        return result;
    }

    /**
     * The absolute channel that reaches exactly one part, the given one.
     * The channel must be on a device port a port of the file addresses, so the file can send it.
     * @param part The part index.
     * @returns The channel, or undefined if no channel the song can send reaches the part alone.
     */
    public soleChannelOf(part: number) {
        const rx = this.parts[part]?.rxChannel;
        if (
            rx === undefined ||
            rx < 0 ||
            rx >= this.parts.length ||
            // A gap between named ports, or a device port that only Rx or RX PORT reaches
            !this.channelHasFilePort(rx)
        )
            return undefined;
        const receivers = this.receiversOf(rx);
        return receivers.length === 1 && receivers[0] === part ? rx : undefined;
    }

    /**
     * If a port the file names has the channel's device port, so the file can send on the channel.
     * The song's channels can cover a device port that no port of the file names (a gap between named ports),
     * or one that only Rx or RX PORT reaches.
     * @param channel The absolute channel.
     */
    public channelHasFilePort(channel: number) {
        return this.ports.portWithOffset(channel & ~0x0f) !== undefined;
    }

    /**
     * The device port of a track's current port.
     * @param track The track index.
     */
    public devicePort(track: number) {
        return this.ports.devicePort(track);
    }

    /**
     * The parts that receive an absolute channel, from the receive table.
     * The list is never changed after it is returned, a rebuild makes new lists.
     * @param channel The absolute channel.
     * @returns The receiving parts, empty when none listens.
     */
    public receiversOf(channel: number) {
        if (this.receiversDirty) {
            this.receiversDirty = false;
            buildReceiveTable(
                this.partIndexes,
                this.rxChannelOf,
                this.receiveTable
            );
        }
        return this.receiveTable[channel] ?? NO_PARTS;
    }

    /**
     * The parts one System Exclusive entry reaches, added to a list once each: a part entry reaches its part,
     * a drum setup every part that uses its map now. The tracker applies an entry to these parts,
     * and the MIDI editor asks it for a message it has yet to write.
     * @param entry The analyzed entry.
     * @param reached The list to add the parts to.
     */
    public addReachedParts(entry: AnalyzedMessage.SysEx, reached: number[]) {
        switch (entry.type) {
            case "Map Drum Setup": {
                for (const part of this.parts)
                    if (
                        drumSetupReaches(part.drumMap, entry.drumMap) &&
                        !reached.includes(part.channel)
                    )
                        reached.push(part.channel);
                return;
            }

            case "Controller Change":
            case "Program Change":
            case "Channel MIDI Param": {
                const part = this.partAt(entry.part);
                if (part && !reached.includes(part.channel))
                    reached.push(part.channel);
                return;
            }
        }
    }

    /**
     * If the options lock the receive channel of a part (see {@link MIDIStateTrackerOptions.lockedRx}).
     * @param part The part.
     * @internal
     */
    protected isRxLocked(part: TrackedPart) {
        return this.options.lockedRx?.has(part.channel) === true;
    }

    /**
     * Sets the absolute receive channel of a part, the single place that does it (like setMIDIParameter).
     * A locked receive channel stays, like in the synthesizer.
     * @param part The part.
     * @param rx The absolute receive channel, -1 is OFF.
     * @internal
     */
    protected setRxChannel(part: TrackedPart, rx: number) {
        if (this.isRxLocked(part)) return;
        // The receive table only depends on the receive channels
        if (rx !== part.rxChannel) this.receiversDirty = true;
        part.rxChannel = rx;
    }

    /**
     * Notes a part parameter the current event wrote.
     * @param part The part.
     * @param parameter The parameter, see part_parameters.ts. -1 is ignored.
     * @internal
     */
    protected wrote(part: TrackedPart, parameter: number) {
        if (parameter >= 0 && this.notingWrites)
            this.writtenParameters.push(
                part.channel * PART_PARAMETER_COUNT + parameter
            );
    }

    /**
     * The part at an absolute channel, if the song has it.
     * @param channel The absolute channel, -1 is none.
     * @internal
     */
    protected partAt(channel: number) {
        return channel >= 0 && channel < this.parts.length
            ? this.parts[channel]
            : undefined;
    }

    /**
     * The system the tracker switches to for a system.
     * @param system The system a reset selects.
     * @internal
     */
    protected replace(system: MIDISystem) {
        return this.options.replaceSystem?.(system) ?? system;
    }
}
