import type { BasicMIDI } from "../../basic_midi";
import { isNoteOn, type MIDIMessage } from "../../midi_message";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import { PortTracker } from "../port_tracker";
import type { EditOptions } from "./types";
import type { EditStep } from "./edit_steps";
import {
    createSourceTracker,
    decideEntry,
    decideEvent,
    decideReset,
    isSystemEntry,
    playingParts,
    processSource
} from "./edit_rules";
import { lockedPatch } from "./lock_units";
import {
    type ParameterCC,
    selectionControllers
} from "../state_tracker/controller_rules";

/**
 * The facts about the edit that need the future, found before the walk.
 * They are kept by the event objects of the file, so the walk's inserts and deletes don't move them.
 * The scan follows the file with its own source tracker and acts on the same decisions as the walk
 * (see decideEvent), it never checks the options on its own.
 * @internal
 */
export interface EditScan {
    /**
     * The resets that get the setup, it goes right after each one when the walk reaches it.
     * A reset is meaningful only if:
     * - A note that the edit keeps comes after it, before the next reset.
     * - It is the last reset of a file without such notes (a setup file, the state it leaves is the one that matters).
     * For example, many MIDIs do:
     *
     * GM -> GS -> note data
     *
     * That GM reset is meaningless, so it can stay unmodified as the actual reset that matters is GS.
     * Meaningful GM ones are replaced with the GM replacement in place
     * (unless the `system` parameter is explicitly set).
     *
     * GM always gets replaced. Even when the setup only has things GM can carry,
     * As this approach is simpler and GS acts like GM with no special messages.
     */
    readonly meaningfulResets: ReadonlySet<MIDIMessage>;
    /**
     * Where the setup goes when the system is cleared. Every reset is deleted, so there is nothing to add it to.
     * It goes in once instead, right before the first note on (on the first track, or for format 2 on the track
     * of the first note that the edit keeps).
     */
    readonly clearedSystemSetup: { track: number; ticks: number } | undefined;
    /**
     * The N/RPN selection events that the walk deletes when it reaches them:
     * a selection goes with the first data entry that reads it, when that data entry is deleted.
     * Testcase: MIDI_Jam & Spoon_Right In The Night.mid, channel 12.
     */
    readonly deletedSelections: ReadonlySet<MIDIMessage>;
    /**
     * The first halves of the relative fine tunes written again, with the file's complete fine tune in cents
     * and their channel (with the port offset).
     * Parameter data arrives as two separate data entries (MSB and LSB, in any order),
     * a fine tune written again from its first half only would have a partial value.
     * When the second half follows before a note, a selection or a reset, the first half is written
     * with the complete value and the second half is deleted (see {@link secondHalves}).
     */
    readonly completedHalves: ReadonlyMap<
        MIDIMessage,
        { readonly value: number; readonly channel: number }
    >;
    /**
     * The second halves of the fine tunes in {@link completedHalves}, the walk deletes them when it reaches them.
     */
    readonly secondHalves: ReadonlySet<MIDIMessage>;
    /**
     * The tracks with a note on that the edit keeps and no MIDI Port event.
     * A setup can't write a port event there: the track's first one would change the port routing of the whole file.
     */
    readonly fixedPortTracks: ReadonlySet<number>;
    /**
     * The last event of the file in the order of the walk, undefined for a file without events.
     */
    readonly lastEvent: MIDIMessage | undefined;
    /**
     * The tick of the last voice message of the file, where the song ends.
     */
    readonly lastVoiceTick: number;
    /**
     * If a note that the edit keeps plays before the file's first reset.
     */
    readonly playsBeforeReset: boolean;
}

/**
 * Checks if the setup needs a reset before it.
 * @param options The edit options.
 */
export function needsReset(options: EditOptions) {
    const requestedSystem = options.midiParams?.system;
    return (
        // A cleared system never gets a replacement reset.
        requestedSystem !== "clear" &&
        // An explicitly requested system always needs its reset.
        (requestedSystem !== undefined ||
            options.fallbackReset !== undefined ||
            // Locked global parameters are written in the setup after a reset
            Object.entries(options.midiParams ?? {}).some(
                ([param, v]) =>
                    param !== "system" && v !== undefined && v !== "clear"
            ) ||
            // Effects need reset too
            options.hasGSEffects ||
            options.hasXGEffects ||
            // User drum as well, only if something is set (removing needs no reset)
            [...(options.userDrumParams?.values() ?? [])].some(
                (set) =>
                    set !== "clear" &&
                    [...set.values()].some(
                        (note) =>
                            note !== "clear" &&
                            // PitchFine is not a thing in GS, it's never written
                            Object.entries(note).some(
                                ([param, v]) =>
                                    param !== "pitchFine" &&
                                    v !== undefined &&
                                    v !== "clear"
                            )
                    )
            ) ||
            // Add only when we have changes, removing them does not warrant the need for a gs reset.
            [...options.channelChanges.values()].some((c) => lockedPatch(c)))
    );
}

/**
 * Checks if the file has a system reset, so one of its resets can be meaningful.
 * The messages are analyzed like the scan does, from the track's device port.
 * The scan may still ignore one (like a device ID the synth doesn't answer to), then the scan only ran for nothing.
 * @param midi The file.
 */
export function hasSystemReset(midi: BasicMIDI) {
    return midi.tracks.some(
        (track) =>
            PortTracker.walkTrack(
                track,
                (e, port) =>
                    e.statusByte === MIDIMessageTypes.systemExclusive &&
                    MIDIUtils.analyzeSysEx(
                        e.data,
                        (midi.getPortOffset(port) ?? 0) / 16
                    ).some((syx) => isSystemEntry(syx))
            ) !== -1
    );
}

/**
 * The N/RPN selection events of a channel after a reset or Reset All Controllers: none, so there is nothing to delete.
 * The scan tracks the ones no data entry has read yet with it, per controller.
 * Some MIDIs send param MSB once and then set via LSB only, like:
 * MSB,
 * LSB,
 * Data,
 * LSB,
 * Data,
 * And even though it violates MIDI 1.0, it works...
 * So a selection is only deleted with the first data entry that reads it (see `EditScan.deletedSelections`),
 * later data entries don't read it again.
 * RPN and NRPN selections are separate, the synth remembers all 4 (MSB and LSB for both).
 * @returns No unread selection event for any controller.
 */
function nullSelection(): Record<ParameterCC, MIDIMessage | undefined> {
    return {
        [MIDIControllers.registeredParameterMSB]: undefined,
        [MIDIControllers.registeredParameterLSB]: undefined,
        [MIDIControllers.nonRegisteredParameterMSB]: undefined,
        [MIDIControllers.nonRegisteredParameterLSB]: undefined
    };
}

/**
 * Marks the selection a data entry reads as read.
 * @param unread The channel's selection events that no data entry has read yet.
 * @param isRegistered If the data entry is for an RPN.
 * @returns The selection events it read first, the walk deletes them with a deleted data entry.
 */
function readSelection(
    unread: Record<ParameterCC, MIDIMessage | undefined>,
    isRegistered: boolean
) {
    const read = new Array<MIDIMessage>();
    for (const cc of selectionControllers(isRegistered)) {
        const e = unread[cc];
        if (e === undefined) continue;
        read.push(e);
        unread[cc] = undefined;
    }
    return read;
}

/**
 * Scans the file before the edit for the facts that need the future.
 * A reset the editor adds is already in the file, the scan sees it like the file's own.
 * @param midi The file, before the edit.
 * @param steps The steps of the edit. Each event is decided with the options of its tick, like in the walk.
 * @returns The facts.
 */
export function scanEdit(midi: BasicMIDI, steps: readonly EditStep[]) {
    let stepIndex = 0;
    let { options } = steps[0];
    const ports = new PortTracker(midi);
    const source = createSourceTracker(midi, options, ports);
    const channelCount = source.parts.length;
    // Only a Map Drum Setup reads the drum maps, and it is never retuned (see the SysEx below)
    const drumMapOf = (part: number) => source.parts[part].drumMap;

    const meaningfulResets = new Set<MIDIMessage>();
    const deletedSelections = new Set<MIDIMessage>();
    const completedHalves = new Map<
        MIDIMessage,
        { value: number; channel: number }
    >();
    const secondHalves = new Set<MIDIMessage>();
    const portEventTracks = new Set<number>();
    const keptNoteTracks = new Set<number>();
    // The last kept reset, it becomes meaningful when a kept note follows it
    let pendingReset: MIDIMessage | undefined;
    let sawNote = false;
    let sawReset = false;
    let playsBeforeReset = false;
    // Like the walk's state: the parts started since the last reset, and per channel the selection events
    // No data entry read yet and the first half of a relative fine tune that awaits its second half
    const notePlayed = new Array<boolean>(channelCount).fill(false);
    const unreadSelection = Array.from({ length: channelCount }, () =>
        nullSelection()
    );
    const firstHalf = new Array<MIDIMessage | undefined>(channelCount);
    // For the setup of a cleared system: the first note on of the file before the edit, without Rx.
    // The earliest note on with a velocity above 0, or the earliest note on of any velocity when there is none.
    // We don't use BasicMIDI.firstNoteOn here, it follows the file's Rx and leaves out the notes of a part with
    // Rx OFF, while the edit keeps the notes no part receives and can change the Rx with its locks.
    // So those notes could play before the setup
    let firstNoteTicks = Infinity;
    let firstAnyNoteTicks = Infinity;
    // For format 2: the first note on that the edit keeps, the notes of cleared channels don't count
    let firstKeptNote: { track: number; ticks: number } | undefined;
    let lastEvent: MIDIMessage | undefined;
    let lastVoiceTick = 0;

    midi.iterate((e, track) => {
        lastEvent = e;
        while (
            stepIndex + 1 < steps.length &&
            steps[stepIndex + 1].ticks <= e.ticks
        )
            options = steps[++stepIndex].options;
        const result = processSource(options, source, ports, e, track);
        if (result.kind === "port") {
            if (PortTracker.portOf(e) !== undefined) portEventTracks.add(track);
            return;
        }
        if (result.kind === "sysex") {
            for (const syx of result.analyzed) {
                if (isSystemEntry(syx)) {
                    // A deleted reset is not tracked, like in the walk
                    if (decideReset(options, e, syx.value) === "delete")
                        continue;
                    // A new reset makes the previous one meaningless
                    pendingReset = e;
                    sawReset = true;
                    notePlayed.fill(false);
                    firstHalf.fill(undefined);
                    for (let c = 0; c < channelCount; c++)
                        unreadSelection[c] = nullSelection();
                    continue;
                }
                // A relative fine tune from a SysEx starts a new message for its part,
                // A later half on the channel the part receives belongs to it
                if (
                    syx.type !== "Channel MIDI Param" ||
                    decideEntry(options, source, syx, drumMapOf) !== "retune"
                )
                    continue;
                const rx = source.parts[syx.part].rxChannel;
                if (rx >= 0 && rx < channelCount) firstHalf[rx] = undefined;
            }
            return;
        }
        if (result.kind !== "voice") return;
        lastVoiceTick = e.ticks;
        const channel = result.channel;
        const decision = decideEvent(options, source, e, result);
        if ((e.statusByte & 0xf0) === MIDIMessageTypes.noteOn) {
            firstAnyNoteTicks = Math.min(firstAnyNoteTicks, e.ticks);
            if (isNoteOn(e)) {
                firstNoteTicks = Math.min(firstNoteTicks, e.ticks);
                if (decision.kind === "keep") {
                    firstKeptNote ??= { track, ticks: e.ticks };
                    keptNoteTracks.add(track);
                }
            }
        }
        // The walk leaves the messages above the file's channels alone,
        // And a deleted or replaced message reads and selects nothing
        if (
            channel < 0 ||
            decision.kind === "delete" ||
            decision.kind === "allNotesOff"
        )
            return;
        if (isNoteOn(e)) {
            // A first note after a reset makes it meaningful
            sawNote = true;
            playsBeforeReset ||= !sawReset;
            if (pendingReset !== undefined) {
                meaningfulResets.add(pendingReset);
                pendingReset = undefined;
            }
            for (const part of playingParts(options, result.receivers))
                notePlayed[part] = true;
            // Rewriting a pending half afterward would change what the note heard
            firstHalf[channel] = undefined;
            return;
        }
        if ((e.statusByte & 0xf0) !== MIDIMessageTypes.controllerChange) return;
        const cc = e.data[0];
        switch (cc) {
            case MIDIControllers.registeredParameterMSB:
            case MIDIControllers.registeredParameterLSB:
            case MIDIControllers.nonRegisteredParameterMSB:
            case MIDIControllers.nonRegisteredParameterLSB: {
                // A new selection starts a new message
                unreadSelection[channel][cc] = e;
                firstHalf[channel] = undefined;
                return;
            }

            case MIDIControllers.resetAllControllers: {
                // RP-15: the selection is set to null
                unreadSelection[channel] = nullSelection();
                firstHalf[channel] = undefined;
                return;
            }

            case MIDIControllers.dataEntryMSB:
            case MIDIControllers.dataEntryLSB: {
                // Each playing part reads the selection of its own mode
                const playing = playingParts(options, result.receivers);
                for (const registered of [true, false]) {
                    if (
                        playing.every(
                            (p) => source.parts[p].isRegistered !== registered
                        )
                    )
                        continue;
                    const read = readSelection(
                        unreadSelection[channel],
                        registered
                    );
                    // The deleted data entry takes the selection it read first with it
                    if (decision.kind !== "keep")
                        for (const selection of read)
                            deletedSelections.add(selection);
                }
                // A relative fine tune after the lead part's first note is written again, the first half waits
                // For the second one
                if (decision.kind !== "retune" || !notePlayed[decision.part])
                    return;
                const half = firstHalf[channel];
                if (half === undefined) {
                    firstHalf[channel] = e;
                    return;
                }
                completedHalves.set(half, { value: decision.value, channel });
                secondHalves.add(e);
                firstHalf[channel] = undefined;
                return;
            }
        }
    });

    // A file without notes (a setup file) gets the setup after its last reset
    if (!sawNote && pendingReset !== undefined)
        meaningfulResets.add(pendingReset);

    let clearedSystemSetup: EditScan["clearedSystemSetup"];
    if (options.midiParams?.system === "clear") {
        if (firstNoteTicks === Infinity) firstNoteTicks = firstAnyNoteTicks;
        if (firstNoteTicks === Infinity) firstNoteTicks = 0;
        // Format 2 tracks play one after another, so the first track may end before the first note.
        // The setup goes on the track of the first note there (it only holds global parameters, no channels)
        clearedSystemSetup =
            midi.format === 2 && firstKeptNote !== undefined
                ? firstKeptNote
                : { track: 0, ticks: Math.max(0, firstNoteTicks) };
    }

    // The tracks with kept notes and no port event
    for (const track of portEventTracks) keptNoteTracks.delete(track);

    return {
        meaningfulResets,
        clearedSystemSetup,
        deletedSelections,
        completedHalves,
        secondHalves,
        fixedPortTracks: keptNoteTracks,
        lastEvent,
        lastVoiceTick,
        playsBeforeReset
    } satisfies EditScan;
}
