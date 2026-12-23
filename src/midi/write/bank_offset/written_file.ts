import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import { MIDIMessageTypes } from "../../enums";
import { MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import {
    canInsertOnPort,
    portEvent,
    PortTracker
} from "../../midi_tools/port_tracker";
import { placeForPart, type PartPlacer } from "../../midi_tools/place_for_part";
import { MIDIStateTracker } from "../../midi_tools/state_tracker/midi_state_tracker";
import {
    BANK_CONTROLLERS,
    type BankKey,
    bankKeyOf,
    partSelectionSysEx,
    partSysExByte,
    type Selection,
    selectionOf,
    writeByte
} from "./selection_messages";

/**
 * A bank select in the written file: a channel bank select or the bank byte of a part System Exclusive.
 * It reaches the parts that receive its channel or the part its entry addresses.
 * Every part it reached shares it, so an edit reaches them all.
 */
interface BankSource {
    readonly event: MIDIMessage;
    /**
     * The index of the bank byte in the event's data.
     */
    readonly index: number;
    /**
     * A program change used it. It is never edited again, as that program change would change too.
     */
    used: boolean;
}

/**
 * The device IDs of the part System Exclusives that go in.
 */
export interface DeviceIDs {
    gs: number;
    xg: number;
}

/**
 * The file as it is written, up to the place the walk is at.
 * It knows what every part selects there and puts selections in around the walk's current event.
 */
export class WrittenFile {
    /**
     * The tracker that has every event of the written file so far, in the order they play.
     */
    public readonly output;
    private readonly midi;
    private readonly deviceIDs;
    private readonly ports;
    /**
     * The bank selects each part has, undefined when the rules set the bank.
     */
    private readonly sources;
    /**
     * Places the messages of one part, shared with the MIDI editor. It also keeps the last wrap of MIDI Port events
     * that went in, so the next one for the same port can join it.
     */
    private readonly placer: PartPlacer;
    /**
     * The track of the current event.
     */
    private track = 0;
    /**
     * The tick time of the current event.
     */
    private ticks = 0;
    /**
     * The walk's event index of every track.
     */
    private indexes = new Array<number>();

    /**
     * @param midi The file, changed in place.
     * @param deviceIDs The device IDs of the part System Exclusives that go in.
     */
    public constructor(midi: BasicMIDI, deviceIDs: DeviceIDs) {
        this.midi = midi;
        this.deviceIDs = deviceIDs;
        this.ports = new PortTracker(midi);
        this.output = new MIDIStateTracker(midi, { ports: this.ports });
        const partCount = midi.midiChannelCount;
        this.sources = {
            msb: new Array<BankSource | undefined>(partCount),
            lsb: new Array<BankSource | undefined>(partCount)
        };
        this.placer = {
            midi,
            output: this.output,
            ports: this.ports,
            insert: this.insert.bind(this),
            remove: (track, index) => {
                // Only the restore of the last wrap, right before the insert, which the walk has passed
                midi.tracks[track].deleteEvent(index);
                this.indexes[track]--;
            },
            lastWrap: undefined,
            canWrap: (track) => canInsertOnPort(midi.tracks[track].events)
        };
    }

    /**
     * Moves on to the walk's next event.
     * @param e The event.
     * @param track Its track.
     * @param indexes The walk's event index of every track, moved with each insert.
     */
    public startEvent(e: MIDIMessage, track: number, indexes: number[]) {
        this.track = track;
        this.ticks = e.ticks;
        this.indexes = indexes;
    }

    /**
     * Passes the current event to the output tracker, once its edits are done.
     */
    public passEvent() {
        this.pass(
            this.midi.tracks[this.track].events[this.indexes[this.track]]
        );
    }

    /**
     * Puts another event in place of the current one.
     */
    public replaceEvent(event: MIDIMessage) {
        this.midi.tracks[this.track].events[this.indexes[this.track]] = event;
    }

    /**
     * Deletes the current event. The events that go in for it are inserted with {@link insertAfter}.
     */
    public deleteEvent() {
        this.midi.tracks[this.track].deleteEvent(this.indexes[this.track]);
        this.indexes[this.track]--;
    }

    /**
     * Inserts an event right before the current one.
     */
    public insertBefore(event: MIDIMessage) {
        this.insert(this.track, this.indexes[this.track], [event]);
    }

    /**
     * Inserts an event right after the current one and after what went in there already.
     */
    public insertAfter(event: MIDIMessage) {
        this.insert(this.track, this.indexes[this.track] + 1, [event]);
    }

    /**
     * The bank select a part has.
     */
    public bankOf(part: number, key: BankKey) {
        const { patch } = this.output.parts[part];
        return key === "msb" ? patch.bankMSB : patch.bankLSB;
    }

    /**
     * What a part has selected.
     */
    public selectedOn(part: number): Selection {
        const { bankMSB, bankLSB, program } = this.output.parts[part].patch;
        return { msb: bankMSB, lsb: bankLSB, program };
    }

    /**
     * The channel (0-15) of the current track that reaches only the given part, undefined if there is none.
     */
    public channelFor(part: number) {
        const offset = this.ports.offset(this.track);
        const channel = this.output.soleChannelOf(part);
        return offset === undefined ||
            channel === undefined ||
            channel < offset ||
            channel >= offset + 16
            ? undefined
            : channel - offset;
    }

    /**
     * Makes the bank byte of a part System Exclusive the bank select a part has.
     */
    public setSource(part: number, key: BankKey, event: MIDIMessage) {
        const index = partSysExByte(event.data, key);
        this.sources[key][part] =
            index === undefined ? undefined : { event, index, used: false };
    }

    /**
     * Marks the bank selects the parts' program changes rely on as used.
     */
    public useSources(parts: readonly number[]) {
        for (const p of parts) {
            const msb = this.sources.msb[p];
            const lsb = this.sources.lsb[p];
            if (msb) msb.used = true;
            if (lsb) lsb.used = true;
        }
    }

    /**
     * Changes the value of the bank select that some parts have.
     * It can take the value when no program change used it yet, and when it is the bank select of these parts and of
     * no other part, which would change with it.
     * @returns False if the bank select stays as it is.
     */
    public editBank(parts: readonly number[], key: BankKey, value: number) {
        const sources = this.sources[key];
        const source = sources[parts[0]];
        if (
            !source ||
            source.used ||
            parts.some((p) => sources[p] !== source) ||
            sources.some((s, p) => s === source && !parts.includes(p))
        )
            return false;
        writeByte(source.event, source.index, value);
        // The output tracker got it with the old value, which no program change used yet.
        // So only the bank of these parts changes
        for (const p of parts) {
            const { patch } = this.output.parts[p];
            if (key === "msb") patch.bankMSB = value;
            else patch.bankLSB = value;
        }
        return true;
    }

    /**
     * Puts one selection for all parts that a channel reaches right before the current event.
     * @param parts The parts the channel reaches.
     * @param target The selection.
     * @param channel The channel (0-15).
     */
    public placeOnChannel(
        parts: readonly number[],
        target: Selection,
        channel: number
    ) {
        this.insert(
            this.track,
            this.indexes[this.track],
            this.channelSelection(parts, target, channel)
        );
        this.selectionPlaced(parts, target);
    }

    /**
     * Puts the selection of one part right before or right after the current event.
     * See {@link placeForPart} for how and for the limits.
     * @param part The part.
     * @param target The selection.
     * @param at Right after the current event only once {@link passEvent} passed it.
     * @returns False if nothing can carry the selection there, it has to wait for a later event.
     */
    public placeOnPart(
        part: number,
        target: Selection,
        at: "before" | "after"
    ) {
        const { system } = this.output;
        const placed = placeForPart(
            this.placer,
            part,
            {
                channel: (channel) =>
                    this.channelSelection([part], target, channel),
                sysEx: (devicePort) =>
                    partSelectionSysEx(
                        system,
                        part,
                        devicePort,
                        this.ticks,
                        target,
                        this.bankOf(part, "lsb") !== target.lsb,
                        this.deviceIDs[
                            BankSelectHacks.isSystemXG(system) ? "xg" : "gs"
                        ]
                    )
            },
            this.track,
            this.indexes[this.track] + (at === "after" ? 1 : 0),
            this.ticks
        );
        if (placed) this.selectionPlaced([part], target);
        return placed;
    }

    /**
     * Marks the bank selects of a selection that went in as used and logs it.
     */
    private selectionPlaced(parts: readonly number[], target: Selection) {
        this.useSources(parts);
        SpessaLog.info(
            `%cAdded a selection for parts ${parts.join(", ")}: ${target.msb}:${target.lsb}:${target.program}`,
            ConsoleColors.info
        );
    }

    /**
     * The messages that select a patch on the parts a channel reaches:
     * a bank select MSB and LSB where the parts need them, then a program change.
     */
    private channelSelection(
        parts: readonly number[],
        target: Selection,
        channel: number
    ) {
        const { ticks } = this;
        const events = new Array<MIDIMessage>();
        for (const key of ["msb", "lsb"] as const)
            if (parts.some((p) => this.bankOf(p, key) !== target[key]))
                events.push(
                    MIDIMessage.controllerChange(
                        ticks,
                        channel,
                        BANK_CONTROLLERS[key],
                        target[key]
                    )
                );
        events.push(MIDIMessage.programChange(ticks, channel, target.program));
        return events;
    }

    /**
     * Inserts events into the current track and passes them to the output tracker.
     * The walk's index of the track moves past each one, so the walk skips them: it stays on the current event
     * for an insert before it, or moves to the last event put in after it.
     * @param track The current track.
     * @param index Where the first event goes.
     * @param events The events.
     * @param port The port the events are for when they are wrapped in MIDI Port events.
     */
    private insert(
        track: number,
        index: number,
        events: MIDIMessage[],
        port?: number
    ) {
        for (const event of events) {
            // A joined wrap goes in place of its old restore, which the output tracker already has.
            // So the track goes back to the wrapped port there. A port event changes nothing else
            if (port !== undefined && this.ports.port(track) !== port)
                this.pass(portEvent(event.ticks, port));
            this.midi.tracks[track].addEvents(index++, event);
            this.indexes[track]++;
            this.pass(event);
        }
    }

    /**
     * Passes an event of the current track to the output tracker and follows its bank selects.
     */
    private pass(event: MIDIMessage) {
        const result = this.output.process(event, this.track);
        const { sources } = this;
        if (selectionOf(event, result) === "reset") {
            sources.msb.fill(undefined);
            sources.lsb.fill(undefined);
            return;
        }
        const { system } = this.output;
        // A part mode sets the bank by the rules, the XG part mode keeps the LSB
        for (const p of result.partModeParts) {
            sources.msb[p] = undefined;
            if (!BankSelectHacks.isSystemXG(system)) sources.lsb[p] = undefined;
        }
        if (
            result.kind === "voice" &&
            (event.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        ) {
            const [controller, value] = event.data;
            const source = { event, index: 1, used: false };
            for (const p of result.receivers) {
                const key = bankKeyOf(false, system, p, controller, value);
                if (key) sources[key][p] = source;
            }
            return;
        }
        if (result.sysExAction !== "apply") return;
        for (const entry of result.analyzed) {
            if (
                entry.type !== "Controller Change" ||
                entry.part < 0 ||
                entry.part >= this.output.parts.length
            )
                continue;
            const { part, controller, value } = entry;
            const key = bankKeyOf(true, system, part, controller, value);
            if (key) this.setSource(part, key, event);
        }
    }
}
