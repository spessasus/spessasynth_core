import type { BasicMIDI } from "../../basic_midi";
import type { MIDIMessage } from "../../midi_message";
import { MIDIMessageTypes } from "../../enums";
import type { EditContext } from "./types";
import { type EditStep, holdChannel } from "./edit_steps";
import { outputSystem } from "./edit_rules";
import { generateSetup, setupPlacement } from "./generate_setup";
import { type LockUnit, setLockOptions } from "./lock_units";
import { openUnit, writeOpenedUnits } from "./write_for_part";

const isVoiceMessage = (e: MIDIMessage) =>
    e.statusByte >= MIDIMessageTypes.noteOff &&
    e.statusByte < MIDIMessageTypes.systemExclusive;

/**
 * The last tick where a step can still go in: it needs a voice message at its tick or an event after it
 * (see {@link startSteps}).
 * @param midi The file.
 */
export function lastStepTick(midi: BasicMIDI) {
    let last = 0;
    for (const { events } of midi.tracks)
        for (const e of events)
            last = Math.max(last, isVoiceMessage(e) ? e.ticks : e.ticks - 1);
    return last;
}

/**
 * Starts every step of the edit that is due at an event, right before the walk handles it: from here on the edit
 * works with the options of the last one.
 * The changes of a step go in right before the current event, at the step's own tick. The meta events and the
 * System Exclusives at that tick go first (a reset there gets the new values in its setup), so the step waits for
 * the first voice message at its tick or the first event after it. All events before that are at or before the tick,
 * so the track stays sorted.
 * @param ctx The edit context.
 * @param e The current event.
 */
export function startSteps(ctx: EditContext, e: MIDIMessage) {
    const { steps } = ctx;
    const isVoice = isVoiceMessage(e);
    for (;;) {
        const next =
            ctx.stepIndex + 1 < steps.length
                ? steps[ctx.stepIndex + 1]
                : undefined;
        const isDue = next !== undefined && next.ticks <= e.ticks;
        const pending = ctx.pendingStep;
        if (pending && (isDue || isVoice || e.ticks > pending.ticks)) {
            writeStep(ctx, pending);
            ctx.pendingStep = undefined;
        }
        if (!isDue) return;
        ctx.stepIndex++;
        holdLastValues(ctx, next);
        ctx.options = next.options;
        ctx.pendingStep = next;
        setLockOptions(ctx.locks, next.options, ctx.parts.length);
        closeClearedUnits(ctx);
    }
}

/**
 * Keeps the last values of what a step clears where the edit still needs them: the fine tune and the key shift, which
 * the tuning units are worked out from, and everything of a part whose locks still wait for its first note.
 * @param ctx The edit context, with the options before the step.
 * @param step The step.
 */
function holdLastValues(ctx: EditContext, step: EditStep) {
    for (const [part, change] of step.options.channelChanges) {
        const before = ctx.options.channelChanges.get(part);
        // The file may not have the part
        if (change === before || part < 0 || part >= ctx.parts.length) continue;
        const status = ctx.parts[part];
        const source = ctx.source.parts[part];
        const fineTune = before?.midiParams?.fineTune;
        if (change.midiParams?.fineTune === "clear" && fineTune !== "clear")
            status.clearedFineTune = fineTune ?? source.fineTune;
        const keyShift = before?.midiParams?.keyShift;
        if (change.midiParams?.keyShift === "clear" && keyShift !== "clear")
            status.clearedKeyShift = keyShift ?? source.keyShift;
        if (before && status.isFirstNoteOn)
            status.heldChange = holdChannel(
                status.heldChange ?? before,
                change
            );
    }
}

/**
 * Writes the changes of a step right before the current event, the global options first.
 * What isn't set up yet waits: the next setup has the global options, and a part gets everything at its first note.
 * A lock that can't be placed stays open, like one that the file changed (see tryUnit).
 * @param ctx The edit context.
 * @param step The step.
 */
function writeStep(ctx: EditContext, step: EditStep) {
    const { cursor, scan } = ctx;
    const hasSetup =
        scan.clearedSystemSetup === undefined
            ? ctx.setupWritten
            : step.ticks > scan.clearedSystemSetup.ticks;
    if (step.setup && hasSetup) {
        // The current event isn't handled yet, so the tracker still has the port before it
        const port = ctx.ports.port(cursor.track);
        cursor.insertInGroup(
            cursor.beforeIndex,
            port,
            ...generateSetup(
                step.setup,
                step.ticks,
                outputSystem(ctx),
                setupPlacement(ctx, cursor.track, port)
            )
        );
        // Its MIDI Port events can let a part's message wrap on the track
        ctx.locks.routing++;
    }
    cursor.withTicks(step.ticks, () => {
        for (const { part, unit } of step.units) {
            // The file may not have the part
            if (
                part < 0 ||
                part >= ctx.parts.length ||
                ctx.parts[part].isFirstNoteOn
            )
                continue;
            // The new value can have a place where the one before it had none, so it is tried in any case
            const open = ctx.parts[part].openUnits.get(unit);
            if (open) open.failedRouting = -1;
            openUnit(ctx, part, unit, undefined);
        }
        writeOpenedUnits(ctx, "before");
    });
}

/**
 * Takes out the open units that the options don't lock any more, a clear has no value for them to wait with.
 * A lock that never found a place before its clear is not heard then, and the part keeps the value it had. We don't keep
 * such a value, because it only happens where no message could reach the part between the two.
 * @param ctx The edit context.
 */
function closeClearedUnits(ctx: EditContext) {
    const { locks, options, parts } = ctx;
    for (const part of locks.openParts) {
        const { openUnits } = parts[part];
        const drums = options.channelChanges.get(part)?.drumParams;
        const isLocked = (unit: LockUnit) => {
            // The receive channel locks are the same in every step, and a cleared part has no other unit
            if (unit === "rx" || locks.unitOrder[part]?.has(unit) === true)
                return true;
            // A map's drum setup and a step open a single drum parameter (see mapDrumWriteBacks and changedUnits)
            const drumKey = /^drumKey(\d+):(\w+)$/.exec(unit);
            if (!drumKey || !(drums instanceof Map)) return false;
            const key = drums.get(Number(drumKey[1]));
            const value =
                key === "clear" ? key : key?.[drumKey[2] as keyof typeof key];
            return value !== undefined && value !== "clear";
        };
        for (const unit of openUnits.keys())
            if (!isLocked(unit)) openUnits.delete(unit);
        if (openUnits.size === 0) locks.openParts.delete(part);
    }
}
