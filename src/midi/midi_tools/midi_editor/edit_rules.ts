import type { BasicMIDI } from "../../basic_midi";
import type { MIDIMessage } from "../../midi_message";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../../enums";
import type { MIDISystem } from "../../../soundbank/types";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { PortTracker } from "../port_tracker";
import {
    MIDIStateTracker,
    type TrackerResult
} from "../state_tracker/midi_state_tracker";
import type { TrackedPart } from "../state_tracker/tracked_part";
import {
    type ParameterCC,
    selectedParameter
} from "../state_tracker/controller_rules";
import type {
    ChannelModification,
    EditContext,
    EditOptions,
    GlobalOptions
} from "./types";
import { canWriteRxLock, drumOption, lockedPatch } from "./lock_units";
import { drumSetupReaches } from "../state_tracker/part_rules";

/**
 * What one voice message of the file becomes in the edited file, decided from the file and the options, and for a map drum setup the drum maps of the edited file.
 * The scan and the walk act on it and don't check the options again.
 * - `keep`: it stays (a kept note can still be transposed). `unrestored` lists the playing parts that drop it for a
 *   cleared parameter or a drum setup, which have no value to write back after it (the walk warns about them).
 *   A part that locks what it writes gets its value back right after it (see openWrittenUnits).
 * - `delete`: it goes away and changes nothing else. A cleared channel's message, or a locked controller,
 *   program change, pitch wheel or pressure. It reads and selects no N/RPN parameter.
 * - `deleteDataEntry`: a data entry of a locked parameter goes away,
 *   with the selection it read first (see the scan).
 * - `allNotesOff`: a mono on or poly on of a cleared poly mode. It also ends the channel's notes,
 *   so an all notes off takes its place.
 * - `retune`: a fine tune data entry, written again with the relative fine tune of `part` added (the lead part,
 *   see leadPart). `value` is the file's fine tune in cents. Like a deleted data entry it takes the selection it read
 *   first with it, and before the part's first note nothing is written (the first note writes the tune).
 *
 * `delete` and `deleteDataEntry` from one part (see decidePart) can name the parameter they have no value to write
 * back for in `unrestored`.
 * @internal
 */
export type EventDecision =
    | { kind: "keep"; unrestored?: readonly UnrestoredPart[] }
    | { kind: "delete"; unrestored?: string }
    | { kind: "deleteDataEntry"; unrestored?: string }
    | { kind: "allNotesOff" }
    | { kind: "retune"; value: number; part: number };

/**
 * A part that hears a kept message although its options drop it, with what the message sets.
 * @internal
 */
export interface UnrestoredPart {
    readonly part: number;
    readonly parameter: string;
}

/**
 * A channel MIDI parameter change, from an RPN or a SysEx.
 * @internal
 */
export type ChannelParamChange = Extract<
    AnalyzedMessage.Any,
    { type: "Channel MIDI Param" }
>;

const KEEP: EventDecision = { kind: "keep" };
const DELETE: EventDecision = { kind: "delete" };
const DELETE_DATA_ENTRY: EventDecision = { kind: "deleteDataEntry" };
const ALL_NOTES_OFF: EventDecision = { kind: "allNotesOff" };

/**
 * The option that replaces each effect, its file messages are deleted when it is set (or cleared).
 * The XG insertion effects have one for all of them (`xgInsertionParams`), so they are not here.
 * @internal
 */
export const EFFECT_OPTIONS = {
    "GS Reverb Param": "gsReverbParams",
    "GS Chorus Param": "gsChorusParams",
    "GS Delay Param": "gsDelayParams",
    "GS Equalizer Param": "gsEqualizerParams",
    "GS Insertion Param": "gsInsertionParams",
    "XG Reverb Param": "xgReverbParams",
    "XG Chorus Param": "xgChorusParams",
    "XG Variation Param": "xgVariationParams"
} as const satisfies Partial<
    Record<AnalyzedMessage.Any["type"], keyof GlobalOptions>
>;

/**
 * Creates the tracker that follows the file before the edit, for the scan and for the walk.
 * A requested system replaces the file's resets and a GM reset counts as its replacement.
 * @param midi The file, before the edit.
 * @param options The edit options.
 * @param ports The port tracker, the source tracker owns it and updates it.
 */
export function createSourceTracker(
    midi: BasicMIDI,
    options: EditOptions,
    ports: PortTracker
) {
    const requestedSystem = options.midiParams?.system;
    // The edited file starts in the synth's default system like the file, the editor replaces resets in place.
    // The tracker would replace its starting system too, so the replacement only starts once the tracker is made
    let replacing = false;
    // The receive channels the edited file gives the parts: a lock the editor writes, and the own channel of a part
    // Whose Rx is cleared or that is cleared, the editor drops their Rx and RX PORT messages.
    // A lock outside the part's group isn't written, the file's Rx stays (writeUnit warns).
    // A cleared part's Rx OFF exists only in the output, see playingParts
    const lockedRx = new Map<number, number>();
    for (const [part, change] of options.channelChanges) {
        const rx = change.midiParams?.rxChannel;
        if (rx === "clear") lockedRx.set(part, part);
        else if (typeof rx === "number" && canWriteRxLock(part, rx))
            lockedRx.set(part, rx);
    }
    for (const part of options.clearedChannels) lockedRx.set(part, part);
    const source = new MIDIStateTracker(midi, {
        lockedRx,
        ports,
        replaceSystem: (system) => {
            if (!replacing) return system;
            // A cleared system has no resets left, the tracker never sees them (see processSource)
            if (requestedSystem !== undefined && requestedSystem !== "clear")
                return requestedSystem;
            // Like the editor's system, a GM reset counts as its replacement
            return system === "gm" ? options.gmReplacement : system;
        }
    });
    replacing = true;
    return source;
}

/**
 * Gives the next event of the file to the source tracker.
 * It also moves the track's port on a port event (tracks without notes too, MuseScore puts the channel setups there).
 * @param options The edit options.
 * @param source The source tracker.
 * @param ports The source tracker's port tracker.
 * @param e The event.
 * @param track The index of its track.
 * @returns What the event did. The object is reused for the next event.
 */
export function processSource(
    options: EditOptions,
    source: MIDIStateTracker,
    ports: PortTracker,
    e: MIDIMessage,
    track: number
) {
    // Analyzed once from the track's device port, for the source tracker and the decision
    const syxs =
        e.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(e.data, ports.devicePort(track))
            : undefined;
    // A cleared system deletes every reset, so the synth never resets and the tracker skips them too
    if (
        options.midiParams?.system === "clear" &&
        syxs?.some((syx) => isSystemEntry(syx))
    ) {
        const result: TrackerResult = {
            kind: "sysex",
            channel: -1,
            receivers: [],
            parts: [],
            partModeParts: [],
            sysExAction: undefined,
            analyzed: syxs,
            written: [],
            routingChanged: false
        };
        return result;
    }
    return source.process(e, track, syxs);
}

/**
 * The system the editor writes for: the output tracker's system.
 * Never GM: the editor does not write for GM, so a GM reset that stays in the file counts as its replacement.
 * That reset has no notes after it before the next reset, so nothing between the two can be heard.
 * @param ctx The edit context.
 */
export function outputSystem(ctx: Pick<EditContext, "options" | "output">) {
    const system = ctx.output.system;
    return system === "gm" ? ctx.options.gmReplacement : system;
}

/**
 * Checks if a System Exclusive entry is a system reset.
 * @param syx The entry.
 */
export function isSystemEntry(
    syx: AnalyzedMessage.SysEx
): syx is Extract<
    AnalyzedMessage.SysEx,
    { type: "Global MIDI Param"; parameter: "system" }
> {
    return syx.type === "Global MIDI Param" && syx.parameter === "system";
}

/**
 * The parts that play a voice message: its receivers in the source tracker, without the cleared parts.
 * A cleared part stays on its own channel in the source (see createSourceTracker) and gets Rx OFF in the output
 * before a message another part plays on it (see openRxUnits).
 * @param options The edit options.
 * @param receivers The parts that receive the message in the source tracker.
 * @returns The list itself when no receiver is cleared.
 */
export function playingParts(
    options: EditOptions,
    receivers: readonly number[]
) {
    const cleared = options.clearedChannels;
    return cleared.size === 0 || receivers.every((p) => !cleared.has(p))
        ? receivers
        : receivers.filter((p) => !cleared.has(p));
}

/**
 * The lead part of a channel's messages: the playing part at the channel's own address when it receives the channel,
 * otherwise the first playing part that does. The notes get its key shift and a retuned fine tune its relative tune
 * (the other parts on the channel play them as they are, the walk warns when their shift differs).
 * @param options The edit options.
 * @param source The source tracker, after it got the message.
 * @param channel The channel, with the port offset.
 * @returns The part, -1 when no part plays the channel.
 */
export function leadPart(
    options: EditOptions,
    source: MIDIStateTracker,
    channel: number
) {
    return leadOf(playingParts(options, source.receiversOf(channel)), channel);
}

/**
 * The lead part among the playing parts of a channel, see {@link leadPart}.
 * @param playing The playing parts.
 * @param channel The channel, with the port offset.
 */
function leadOf(playing: readonly number[], channel: number) {
    if (playing.length === 0) return -1;
    return playing.includes(channel) ? channel : playing[0];
}

/**
 * Decides what a voice message of the file becomes. The scan and the walk both ask this.
 * Every part that plays it decides on its own (see decidePart):
 * - No part receives it: it stays as the file has it.
 * - Only cleared parts receive it, or every playing part drops it: it goes.
 * - Otherwise it stays, as the lead part's retune when it has one (see leadPart). The parts that drop it get their
 *   locked value back right after it, or are listed in `unrestored` when they have none.
 * System Exclusive entries are decided by {@link decideEntry} and resets by {@link decideReset}.
 * @param options The edit options.
 * @param source The source tracker, after it got the message.
 * @param e The voice message.
 * @param result The source tracker's result for it.
 */
export function decideEvent(
    options: EditOptions,
    source: MIDIStateTracker,
    e: MIDIMessage,
    result: TrackerResult
) {
    const channel = result.channel;
    // Above the file's channels nothing plays, the voice messages are left alone (the sequencer drops them).
    // A message no part receives is kept as the file has it, it changes nothing for any part
    if (channel < 0 || result.receivers.length === 0) return KEEP;
    const playing = playingParts(options, result.receivers);
    if (playing.length === 0) return DELETE;
    if (playing.length === 1)
        return decidePart(options, source.parts[playing[0]], e);
    const lead = leadOf(playing, channel);
    let leadDecision = KEEP;
    let keeps = false;
    const unrestored = new Array<UnrestoredPart>();
    for (const part of playing) {
        const decision = decidePart(options, source.parts[part], e);
        if (part === lead) leadDecision = decision;
        switch (decision.kind) {
            case "keep":
            case "retune": {
                keeps = true;
                break;
            }

            case "allNotesOff": {
                unrestored.push({ part, parameter: "poly mode" });
                break;
            }

            case "delete":
            case "deleteDataEntry": {
                if (decision.unrestored !== undefined)
                    unrestored.push({ part, parameter: decision.unrestored });
            }
        }
    }
    // Every playing part drops it, they all decide the same kind for one message
    if (!keeps) return leadDecision;
    if (leadDecision.kind === "retune") return leadDecision;
    return unrestored.length === 0
        ? KEEP
        : ({ kind: "keep", unrestored } satisfies EventDecision);
}

/**
 * Decides what a voice message of the file means for one part that plays it, from the part's options.
 * @param options The edit options.
 * @param part The part in the source tracker, after it got the message.
 * @param e The voice message.
 */
function decidePart(
    options: EditOptions,
    part: TrackedPart,
    e: MIDIMessage
): EventDecision {
    const change = options.channelChanges.get(part.channel);
    switch (e.statusByte & 0xf0) {
        case MIDIMessageTypes.programChange: {
            if (!change?.patch) return KEEP;
            return change.patch === "clear"
                ? { kind: "delete", unrestored: "patch" }
                : DELETE;
        }

        case MIDIMessageTypes.pitchWheel: {
            const value = change?.midiParams?.pitchWheel;
            if (value === undefined) return KEEP;
            return value === "clear"
                ? { kind: "delete", unrestored: "pitch wheel" }
                : DELETE;
        }

        case MIDIMessageTypes.channelPressure: {
            const value = change?.midiParams?.pressure;
            if (value === undefined) return KEEP;
            return value === "clear"
                ? { kind: "delete", unrestored: "pressure" }
                : DELETE;
        }

        case MIDIMessageTypes.controllerChange: {
            const cc = e.data[0] as MIDIController;
            if (deletesController(change, cc)) {
                if (
                    cc === MIDIControllers.monoModeOn ||
                    cc === MIDIControllers.polyModeOn
                )
                    return ALL_NOTES_OFF;
                const cleared = clearedController(change, cc);
                return cleared === undefined
                    ? DELETE
                    : { kind: "delete", unrestored: cleared };
            }
            if (
                cc !== MIDIControllers.dataEntryMSB &&
                cc !== MIDIControllers.dataEntryLSB
            )
                return KEEP;
            // A data entry: what the selected parameter means. Unrecognized parameters are kept as-is
            const data = parameterMeaning(part);
            switch (data.type) {
                case "Channel Drum Setup": {
                    // The tracker doesn't follow drum setups, so there is never a value to write back
                    return drumOption(
                        change?.drumParams,
                        data.key,
                        data.parameter
                    ) === undefined
                        ? KEEP
                        : { kind: "deleteDataEntry", unrestored: "drum setup" };
                }

                case "Controller Change": {
                    // NRPN can change controllers too!
                    if (!deletesController(change, data.controller))
                        return KEEP;
                    const cleared = clearedController(change, data.controller);
                    return cleared === undefined
                        ? DELETE_DATA_ENTRY
                        : { kind: "deleteDataEntry", unrestored: cleared };
                }

                case "Channel MIDI Param": {
                    const decision = decideChannelParam(
                        options,
                        part.channel,
                        data
                    );
                    if (decision === "drop")
                        return change?.midiParams?.[data.parameter] === "clear"
                            ? {
                                  kind: "deleteDataEntry",
                                  unrestored: data.parameter
                              }
                            : DELETE_DATA_ENTRY;
                    // Only a fine tune is retuned, the parameter check is for the value's type
                    return decision === "retune" &&
                        data.parameter === "fineTune"
                        ? {
                              kind: "retune",
                              value: data.value,
                              part: part.channel
                          }
                        : KEEP;
                }
            }
            return KEEP;
        }
    }
    return KEEP;
}

/**
 * What a controller change that the options delete sets, when the options clear it and have no value to write back.
 * @param change The part's options.
 * @param cc The controller number.
 * @returns A name for the warning, undefined when the options lock it.
 */
function clearedController(
    change: ChannelModification | undefined,
    cc: MIDIController
) {
    const value = change?.controllers?.get(cc);
    if (value === "clear") return `controller ${cc}`;
    // A bank select goes with a locked or cleared patch, the locked one comes back with the next program change
    if (
        value === undefined &&
        (cc === MIDIControllers.bankSelect ||
            cc === MIDIControllers.bankSelectLSB) &&
        change?.patch === "clear"
    )
        return "patch";
    return undefined;
}

/**
 * Decides what a system reset of the file becomes: deleted when the system is cleared,
 * replaced in place with the requested system's reset when another system is requested.
 * @param options The edit options.
 * @param e The reset event.
 * @param system The system it resets to.
 * @returns "keep", "delete" or "replace".
 */
export function decideReset(
    options: EditOptions,
    e: MIDIMessage,
    system: MIDISystem
) {
    const requested = options.midiParams?.system;
    if (requested === "clear") return "delete";
    if (requested === undefined) return "keep";
    // A GS exit (40 00 7F 7F, also 50) counts as a GS reset, but the SC-55, SC-55mkII, SC-8850 and SC-VA
    // Ignore it (verified on hardware), so it becomes a real GS reset too
    const gsExit =
        e.data[0] === 0x41 &&
        (e.data[4] === 0x40 || e.data[4] === 0x50) &&
        e.data[5] === 0x00 &&
        e.data[6] === 0x7f &&
        e.data[7] >= 0x7f;
    return system === requested && !gsExit ? "keep" : "replace";
}

/**
 * Decides what one entry of a System Exclusive becomes (a reset is decided by {@link decideReset}):
 * kept, dropped, or written again with the relative fine tune added (`retune`).
 * @param options The edit options.
 * @param source The source tracker, after it got the event.
 * @param syx The entry.
 * @param drumMapOf The drum map of a part, for the drum setups that edit a whole map.
 */
export function decideEntry(
    options: EditOptions,
    source: MIDIStateTracker,
    syx: AnalyzedMessage.SysEx,
    drumMapOf: (part: number) => number
) {
    if ("part" in syx) {
        // Clear channel sysExes too
        if (options.clearedChannels.has(syx.part)) return "drop";
        // Testcase: XG_[Th07] (MU2000EX Arrangements)/th07_19.mid
        // Kept as it is, the file has no such channel to track
        if (syx.part < 0 || syx.part >= source.parts.length) return "keep";
    }
    switch (syx.type) {
        case "Map Drum Setup": {
            return shouldClearMapDrum(
                options,
                source.parts.length,
                drumMapOf,
                syx
            )
                ? "drop"
                : "keep";
        }

        case "GS Reverb Param":
        case "GS Chorus Param":
        case "GS Delay Param":
        case "GS Equalizer Param":
        case "GS Insertion Param":
        case "XG Reverb Param":
        case "XG Chorus Param":
        case "XG Variation Param": {
            // Delete all params of this effect since we're setting new ones
            const option = options[EFFECT_OPTIONS[syx.type]];
            return option ? "drop" : "keep";
        }

        case "XG Insertion Param": {
            // Delete all insertion params since we're setting new ones
            return options.xgInsertionParams?.get(syx.insertionNumber)
                ? "drop"
                : "keep";
        }

        case "Program Change": {
            // SysEx can change programs.
            // The editor follows the synth here, it ignores the GS/XG receive switches
            // (they analyze as Ignored Param or Other With Data and stay in the file as they are)
            return options.channelChanges.get(syx.part)?.patch
                ? "drop"
                : "keep";
        }

        case "Global MIDI Param": {
            return syx.parameter === "system" ||
                options.midiParams?.[syx.parameter] === undefined
                ? "keep"
                : "drop";
        }

        case "Channel MIDI Param": {
            return decideChannelParam(options, syx.part, syx);
        }

        case "Controller Change": {
            // SysEx can change controllers too!
            return deletesController(
                options.channelChanges.get(syx.part),
                syx.controller
            )
                ? "drop"
                : "keep";
        }

        case "User Drum Setup": {
            return drumOption(
                options.userDrumParams?.get(syx.drumSet),
                syx.midiNote,
                syx.parameter
            ) === undefined
                ? "keep"
                : "drop";
        }
    }
    return "keep";
}

/**
 * Checks if a drum setup System Exclusive goes. It specifies a map rather than a channel, and like in the synth,
 * it edits the key on every part whose drum map it reaches. So it goes only when every part on the map locks or
 * clears the parameter. Otherwise it stays for the parts that don't, and the ones that lock it get their value back
 * right after it (see `openWrittenUnits`). The walk still removes it when one of those has no channel of its own
 * (see `handleSysEx`).
 * Cleared parts play nothing and don't count. A map no part uses keeps the message.
 * @param options The edit options.
 * @param partCount The number of parts of the file.
 * @param drumMapOf The drum map each part uses.
 * @param setup The drum setup.
 */
function shouldClearMapDrum(
    options: EditOptions,
    partCount: number,
    drumMapOf: (part: number) => number,
    setup: AnalyzedMessage.MapDrumSetup
) {
    let reached = false;
    // The synth applies map edits to the parts of every port
    for (let part = 0; part < partCount; part++) {
        if (
            options.clearedChannels.has(part) ||
            !drumSetupReaches(drumMapOf(part), setup.drumMap)
        )
            continue;
        const drums = options.channelChanges.get(part)?.drumParams;
        if (drumOption(drums, setup.key, setup.parameter) === undefined)
            return false;
        reached = true;
    }
    return reached;
}

/**
 * Decides what a channel MIDI parameter change becomes, from an RPN or a SysEx.
 * It is dropped if the parameter (or the drum mode, through a locked patch) is locked,
 * and a fine tune is written again with the relative fine tune added (`retune`).
 * @param options The edit options.
 * @param channel The channel, with the port offset.
 * @param data The parameter and its value.
 */
export function decideChannelParam(
    options: EditOptions,
    channel: number,
    data: Pick<ChannelParamChange, "parameter">
) {
    const channelChange = options.channelChanges.get(channel);
    // RX PORT stays as the file has it, except for a written Rx channel lock (like in the synth, the lock freezes the
    // Port too) and a cleared Rx channel.
    // A lock outside the part's group isn't written, the file's Rx messages and RX PORT stay together
    if (data.parameter === "rxPort") {
        const lockedRx = channelChange?.midiParams?.rxChannel;
        return lockedRx === undefined ||
            (typeof lockedRx === "number" && !canWriteRxLock(channel, lockedRx))
            ? "keep"
            : "drop";
    }

    // Locked, remove
    // The first note on inserts the locked value with the relative tune added, so we delete it here.
    // A receive channel lock outside the part's group is not written, so the file's message stays
    const locked = channelChange?.midiParams?.[data.parameter];
    const keepsFileRx =
        data.parameter === "rxChannel" &&
        typeof locked === "number" &&
        !canWriteRxLock(channel, locked);
    if (locked !== undefined && !keepsFileRx) return "drop";
    // A locked patch owns the drum mode too, like bank select.
    // A cleared patch only removes program changes and bank selects, the drum mode stays
    if (data.parameter === "drumMap" && lockedPatch(channelChange))
        return "drop";
    // TONE MAP-0 NUMBER picks the map of bank LSB 0, so it goes with the patch like the bank selects.
    // The synthesizer ignores it with a locked bank LSB too
    if (
        data.parameter === "toneMap0" &&
        (channelChange?.patch ||
            typeof channelChange?.controllers?.get(
                MIDIControllers.bankSelectLSB
            ) === "number")
    )
        return "drop";
    // The file's fine tune is written again with the relative tune added
    return data.parameter === "fineTune" && channelChange?.fineTune
        ? "retune"
        : "keep";
}

/**
 * Checks if the options delete a controller change: a locked controller,
 * a bank select of a part with a locked patch, a mono on or poly on with a cleared poly mode, or a pan that would turn off a locked random pan.
 * @param channelChange The channel's options.
 * @param cc The controller number.
 */
export function deletesController(
    channelChange: ChannelModification | undefined,
    cc: MIDIController
) {
    if (channelChange?.controllers?.get(cc) !== undefined) return true;
    switch (cc) {
        case MIDIControllers.bankSelect:
        case MIDIControllers.bankSelectLSB: {
            return Boolean(channelChange?.patch);
        }

        case MIDIControllers.monoModeOn:
        case MIDIControllers.polyModeOn: {
            // A cleared poly mode removes the file's mono on and poly on. A lock leaves them, it is written after them
            return channelChange?.midiParams?.polyMode === "clear";
        }

        case MIDIControllers.pan: {
            // Random pan gets disabled by regular pan, prevent that here
            return channelChange?.midiParams?.randomPan === true;
        }
    }
    return false;
}

/**
 * What a data entry means: the part's selected RPN or NRPN with its data entry value, like the synth reads it.
 * Unlike the synth, an NRPN is read in every system (the editor also edits the NRPN that GM ignores).
 * @param part The part whose registers the data entry reads, after the source tracker got it.
 * The result is addressed to the part.
 * @param value The 14-bit data entry value, the part's current one by default.
 */
export function parameterMeaning(
    part: TrackedPart,
    value = part.controllers[MIDIControllers.dataEntryMSB]
) {
    const selected = selectedParameter(part.controllers, part.isRegistered);
    return part.isRegistered
        ? MIDIUtils.analyzeRPN(part.channel, selected, value)
        : MIDIUtils.analyzeNRPN(part.channel, selected, value);
}

/**
 * Marks the selection a data entry reads as read.
 * @param unread The channel's selection events that no data entry has read yet.
 * @param isRegistered If the data entry is for an RPN.
 * @returns The selection events it read first, the walk deletes them with a deleted data entry.
 */
export function readSelection(
    unread: Record<ParameterCC, MIDIMessage | undefined>,
    isRegistered: boolean
) {
    const read = new Array<MIDIMessage>();
    const selection = isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
    for (const cc of selection) {
        const e = unread[cc];
        if (e === undefined) continue;
        read.push(e);
        unread[cc] = undefined;
    }
    return read;
}
