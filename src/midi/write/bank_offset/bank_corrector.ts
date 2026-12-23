import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import * as MIDIPatchTools from "../../../soundbank/basic_soundbank/midi_patch_tools";
import type { MIDIController } from "../../enums";
import { MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import type * as AnalyzedMessage from "../../midi_tools/analyzed_message";
import * as MIDIUtils from "../../midi_tools/midi_utils";
import {
    MIDIStateTracker,
    type MIDIStateTrackerOptions,
    type TrackerResult
} from "../../midi_tools/state_tracker/midi_state_tracker";
import * as PartRules from "../../midi_tools/state_tracker/part_rules";
import {
    BANK_CONTROLLERS,
    type BankKey,
    bankKeyOf,
    bankSysEx,
    isSelectionByte,
    partSysExByte,
    sameSelection,
    selectingParts,
    type Selection,
    selectionOf,
    writeByte
} from "./selection_messages";
import { type DeviceIDs, WrittenFile } from "./written_file";

/**
 * What the correction knows about the file before the walk.
 */
export interface BankCorrectorOptions {
    /**
     * The bank offset of the embedded sound bank.
     */
    readonly bankOffset: number;
    /**
     * Finds the preset of the embedded sound bank that a patch plays in the file as it was written.
     */
    readonly getPreset: MIDIStateTrackerOptions["getPreset"];
    /**
     * If each GM System On becomes a GS reset.
     */
    readonly replaceGM: boolean;
    /**
     * Per part, which of its selections a note plays, counted from 1.
     */
    readonly heard: readonly ReadonlySet<number>[];
    /**
     * The parameter changes that came from bulk dumps. They never become channel messages.
     */
    readonly splitMessages: ReadonlySet<MIDIMessage>;
    readonly deviceIDs: DeviceIDs;
}

/**
 * A program change of the file, as a channel message or in a part System Exclusive.
 */
interface ProgramChange {
    /**
     * The parts it reaches.
     */
    readonly parts: readonly number[];
    /**
     * The program the file selects.
     */
    readonly program: number;
    readonly event: MIDIMessage;
    /**
     * The index of the program in the event's data, undefined if it can't change.
     */
    readonly index: number | undefined;
    /**
     * The bank selects of the same message, which the output tracker doesn't have yet.
     */
    readonly banks?: Partial<Record<BankKey, number>>;
    /**
     * Puts a bank select right before the program change.
     */
    readonly insertBank: (key: BankKey, value: number) => unknown;
}

/**
 * A corrected selection that a part gets on its own.
 */
interface PartSelection {
    readonly part: number;
    readonly target: Selection;
}

/**
 * Corrects the events of a file one by one, see `correctBankOffsetInternal` for how.
 */
export class BankCorrector {
    private readonly midi;
    private readonly options;
    /**
     * The tracker of the file as it was, which decides the preset every part plays.
     */
    private readonly source;
    private readonly written;
    /**
     * The corrected selection of a part, waiting for a place.
     */
    private readonly pending;
    /**
     * How many times each part has selected a preset.
     */
    private readonly selectionCounts;
    /**
     * The warnings shown so far, each one is shown once.
     */
    private readonly warnings = new Set<string>();

    /**
     * @param midi The file, changed in place.
     * @param options What the correction knows about the file.
     */
    public constructor(midi: BasicMIDI, options: BankCorrectorOptions) {
        this.midi = midi;
        this.options = options;
        this.source = new MIDIStateTracker(midi, {
            getPreset: options.getPreset
        });
        this.written = new WrittenFile(midi, options.deviceIDs);
        this.pending = new Array<Selection | undefined>(midi.midiChannelCount);
        this.selectionCounts = new Int32Array(midi.midiChannelCount);
    }

    /**
     * Corrects the next event of the walk.
     * @param e The event.
     * @param track Its track.
     * @param indexes The walk's event index of every track, moved with each insert.
     */
    public correct(e: MIDIMessage, track: number, indexes: number[]) {
        const { written, pending } = this;
        written.startEvent(e, track, indexes);
        const result = this.source.process(e, track);
        const selection = selectionOf(e, result);
        const selecting = selectingParts(
            selection,
            result,
            this.midi.midiChannelCount
        );
        // The event selects for these parts, so it replaces a selection of theirs that waits
        for (const p of selecting) {
            this.selectionCounts[p]++;
            pending[p] = undefined;
        }
        this.placePending(e, track, result);

        // The selections of the parts that a program change on a shared channel can't select right
        let layered = new Array<PartSelection>();
        if (result.kind === "voice" && selection === "program") {
            layered = this.correctChannelProgram(e, result.receivers);
        } else if (result.sysExAction === "gm" && this.options.replaceGM) {
            written.replaceEvent(MIDIUtils.reset(e.ticks, "gs"));
            SpessaLog.info(
                "%cReplaced a GM System On with a GS reset.",
                ConsoleColors.info
            );
        } else if (result.sysExAction === "apply") {
            if (this.replaceSysEx(e, result.analyzed)) return;
            this.correctSysEx(e, result.analyzed);
        }

        written.passEvent();
        // A part nothing can carry here waits for an event that reaches it
        for (const { part, target } of layered)
            if (!written.placeOnPart(part, target, "after"))
                pending[part] = target;
        if (selection === "reset" || selection === "partMode")
            this.selectAgain(selecting);
        written.useSources(selecting);
    }

    /**
     * Shows a warning once.
     */
    private warnOnce(message: string) {
        if (this.warnings.has(message)) return;
        this.warnings.add(message);
        SpessaLog.warn(message);
    }

    /**
     * What the written file should select on a part: the preset the source tracker picked, at the bank offset.
     * The presets are shifted like the sound bank manager does it, XG drum banks (120 and 127) stay.
     * In a GM span that becomes GS it is the preset GM picked, which the GS file then selects with a bank.
     * @param part The part.
     * @param selected What the file selects on the part, for the banks that stay.
     * @returns The selection, or undefined when the file's selection stays.
     */
    private targetOf(part: number, selected: Selection) {
        const { preset, userDrumSet, patch } = this.source.parts[part];
        const { system } = this.written.output;
        const { bankOffset } = this.options;
        // A GM span that stays GM in the written file ignores channel bank selects, so the selection stays.
        // A user drum set is not in the sound bank, and without a preset nothing plays
        if (system === "gm" || !preset || userDrumSet >= 0) return undefined;
        const name = MIDIPatchTools.toMIDIString(preset);
        // XG drums that fell back to a GM/GS kit: the drum bank stays, so the part still asks for drums
        if (preset.isGMGSDrum && BankSelectHacks.isSystemXG(system)) {
            this.warnOnce(
                `An XG or GM2 drum request falls back to the GM/GS kit ${name}. ` +
                    "The request stays, so the player's main bank kit will most likely play instead of the embedded one."
            );
            const target = { ...selected, program: preset.program };
            return isSelectionByte(target) ? target : undefined;
        }
        const msb = BankSelectHacks.addBankOffset(
            preset.bankMSB,
            bankOffset,
            true
        );
        // The protected XG drum part refuses a melodic bank, the file's selection stays
        if (!PartRules.acceptsBankMSB(false, system, part, msb))
            return undefined;
        // XG chooses the drum setup by the bank alone.
        // A bank of another kind would move the part into or out of its drum setup
        if (
            BankSelectHacks.isSystemXG(system) &&
            BankSelectHacks.selectsXGDrumKit(msb) !==
                BankSelectHacks.selectsXGDrumKit(patch.bankMSB)
        ) {
            this.warnOnce(
                `The preset ${name} needs bank ${msb} at offset ${bankOffset}, ` +
                    `which changes the XG drum setup of bank ${patch.bankMSB}. The file's bank stays, it may not play.`
            );
            return undefined;
        }
        // The sound bank manager leaves such a preset out, or a player reads the bank as a drum bank
        const isClamped = preset.bankMSB + bankOffset > 127;
        if (
            !preset.isGMGSDrum &&
            bankOffset > 0 &&
            !BankSelectHacks.isXGDrum(preset.bankMSB) &&
            (isClamped || msb === 120 || msb === 126 || msb === 127)
        )
            this.warnOnce(
                `The melodic preset ${name} lands on bank ${msb} at offset ${bankOffset}` +
                    `${isClamped ? " (clamped)" : ", a drum bank"}, it may not play.`
            );
        const target = { msb, lsb: preset.bankLSB, program: preset.program };
        if (!isSelectionByte(target)) {
            this.warnOnce(
                `The preset ${name} can't be selected with MIDI messages, it stays as the file has it.`
            );
            return undefined;
        }
        return target;
    }

    /**
     * Puts the selections that wait right before the current event, if it reaches their parts:
     * by channel when the event's channel reaches only waiting parts that need the same selection,
     * otherwise each part on its own.
     * @param e The event.
     * @param track Its track.
     * @param result What the source tracker found out about it.
     */
    private placePending(e: MIDIMessage, track: number, result: TrackerResult) {
        const { written, pending } = this;
        const reached =
            result.kind === "voice" ? result.receivers : result.parts;
        const waiting = reached.filter((p) => pending[p] !== undefined);
        if (waiting.length === 0) return;
        const first = pending[waiting[0]]!;
        if (
            result.kind === "voice" &&
            waiting.length === reached.length &&
            waiting.every((p) => sameSelection(pending[p]!, first))
        ) {
            written.placeOnChannel(waiting, first, e.statusByte & 0x0f);
            for (const p of waiting) pending[p] = undefined;
            return;
        }
        for (const p of waiting) {
            // The output tracker doesn't have the event yet, so an Rx change in it doesn't move the part yet.
            // A part nothing can carry here keeps waiting for another event
            if (written.placeOnPart(p, pending[p]!, "before"))
                pending[p] = undefined;
            else
                this.warnOnce(
                    `Part ${p} can't get its selection before an event from port ${this.source.devicePort(track)} that reaches it, ` +
                        "it waits for another event, and the part may play the wrong preset until then."
                );
        }
    }

    /**
     * Selects the presets of the parts again, right after a reset or a part mode change selected others on them.
     * The program change of that event already ran, so a selection right after it changes nothing but the preset.
     * Only a selection a note plays is corrected.
     */
    private selectAgain(parts: readonly number[]) {
        for (const p of parts) {
            if (!this.options.heard[p].has(this.selectionCounts[p])) continue;
            const selected = this.written.selectedOn(p);
            const target = this.targetOf(p, selected);
            if (!target || sameSelection(target, selected)) continue;
            // Otherwise the selection waits for the first event that reaches the part
            if (!this.written.placeOnPart(p, target, "after"))
                this.pending[p] = target;
        }
    }

    /**
     * Corrects a program change for the parts it reaches, after the source tracker processed it
     * and before the output tracker gets it.
     * When the parts need different selections, the file's bank and program stay.
     * @returns The selections of the parts that would then play the wrong preset, empty if the change is corrected.
     */
    private correctProgram(change: ProgramChange) {
        const { parts, program, event, index, banks, insertBank } = change;
        const selections = parts.map((part) => {
            const file = {
                ...this.written.selectedOn(part),
                ...banks,
                program
            };
            return { part, file, target: this.targetOf(part, file) ?? file };
        });
        const uncorrected = new Array<PartSelection>();
        if (selections.length === 0) return uncorrected;
        const { target } = selections[0];
        if (
            isSelectionByte(target) &&
            (index !== undefined || target.program === program) &&
            selections.every((s) => sameSelection(s.target, target))
        ) {
            if (index !== undefined) writeByte(event, index, target.program);
            for (const key of ["msb", "lsb"] as const) {
                const value = target[key];
                if (
                    selections.some((s) => s.file[key] !== value) &&
                    !this.written.editBank(parts, key, value)
                )
                    insertBank(key, value);
            }
        } else {
            for (const s of selections)
                if (
                    isSelectionByte(s.target) &&
                    !sameSelection(s.target, s.file)
                )
                    uncorrected.push(s);
        }
        // The program change uses the bank selects, they are never edited again
        this.written.useSources(parts);
        return uncorrected;
    }

    /**
     * Corrects a program change of a channel, see {@link correctProgram}.
     * @param e The program change.
     * @param parts The parts it reaches.
     */
    private correctChannelProgram(e: MIDIMessage, parts: readonly number[]) {
        const { written } = this;
        const layered = this.correctProgram({
            parts,
            program: e.data[0],
            event: e,
            index: 0,
            insertBank: (key, value) => {
                const event = MIDIMessage.controllerChange(
                    e.ticks,
                    e.statusByte & 0x0f,
                    BANK_CONTROLLERS[key],
                    value
                );
                written.insertBefore(event);
            }
        });
        if (layered.length > 0)
            SpessaLog.info(
                `%cThe parts ${parts.join(", ")} need different banks for one program change, each gets its own selection after it.`,
                ConsoleColors.info
            );
        return layered;
    }

    /**
     * Replaces a System Exclusive with channel messages, when every entry has an equivalent one on a channel of this
     * track's port that reaches only the entry's part.
     * @returns False if it stays.
     */
    private replaceSysEx(
        e: MIDIMessage,
        analyzed: readonly AnalyzedMessage.SysEx[]
    ) {
        const { written } = this;
        if (analyzed.length === 0 || this.options.splitMessages.has(e))
            return false;
        const { system } = written.output;
        const replaced = new Array<{
            entry: Extract<
                | AnalyzedMessage.ControllerChange
                | AnalyzedMessage.ProgramChange,
                AnalyzedMessage.PartAddress
            >;
            channel: number;
        }>();
        for (const entry of analyzed) {
            // GM ignores a channel bank select, so there it has no channel form
            if (!PartRules.hasEquivalentChannelForm(entry, system))
                return false;
            const channel = written.channelFor(entry.part);
            if (channel === undefined) return false;
            replaced.push({ entry, channel });
        }

        written.deleteEvent();
        const insertController = (
            channel: number,
            controller: MIDIController,
            value: number
        ) => {
            const event = MIDIMessage.controllerChange(
                e.ticks,
                channel,
                controller,
                value
            );
            written.insertAfter(event);
        };
        for (const { entry, channel } of replaced) {
            if (entry.type === "Controller Change") {
                insertController(channel, entry.controller, entry.value);
                continue;
            }
            const event = MIDIMessage.programChange(
                e.ticks,
                channel,
                entry.value
            );
            this.correctProgram({
                parts: [entry.part],
                program: entry.value,
                event,
                index: 0,
                insertBank: (key, value) => {
                    insertController(channel, BANK_CONTROLLERS[key], value);
                }
            });
            written.insertAfter(event);
        }
        SpessaLog.info(
            "%cReplaced a System Exclusive with channel messages.",
            ConsoleColors.info
        );
        return true;
    }

    /**
     * Corrects the bank, program and tone map bytes of a System Exclusive that stays.
     */
    private correctSysEx(
        e: MIDIMessage,
        analyzed: readonly AnalyzedMessage.SysEx[]
    ) {
        const { written } = this;
        const { system, parts } = written.output;
        // The bank selects of this message, for the program after them (the GS tone number has both)
        const banks: Partial<Record<BankKey, number>> = {};
        for (const entry of analyzed) {
            if (
                !("part" in entry) ||
                entry.part < 0 ||
                entry.part >= parts.length
            )
                continue;
            const { part } = entry;
            // Every corrected selection has the bank LSB of its preset.
            // With a TONE MAP-0 NUMBER in effect, a bank LSB of 0 would play that map instead.
            // So the message (40 4x 01) selects map 0 in the written file
            if (
                entry.type === "Channel MIDI Param" &&
                entry.parameter === "toneMap0"
            )
                writeByte(e, 7, 0);
            else if (entry.type === "Controller Change") {
                const { controller, value } = entry;
                const key = bankKeyOf(true, system, part, controller, value);
                if (!key) continue;
                written.setSource(part, key, e);
                banks[key] = value;
            } else if (entry.type === "Program Change") {
                const uncorrected = this.correctProgram({
                    parts: [part],
                    program: entry.value,
                    event: e,
                    index: partSysExByte(e.data, "program"),
                    banks,
                    insertBank: (key, value) => {
                        written.insertBefore(bankSysEx(e, key, value));
                    }
                });
                if (uncorrected.length > 0)
                    SpessaLog.warn(
                        `The program change of part ${part} can't be corrected, it stays as it is.`
                    );
            }
        }
    }
}
