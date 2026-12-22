import type { BasicMIDI } from "../../basic_midi";
import type { MIDIMessage } from "../../midi_message";
import { MIDIMessageTypes } from "../../enums";
import type { EditContext } from "./types";
import type { EditStep } from "./edit_steps";
import { outputSystem } from "./edit_rules";
import { generateSetup, setupPlacement } from "./generate_setup";
import { lockedPatch, setLockOptions } from "./lock_units";
import { openUnit, writeOpenedUnits } from "./write_for_part";

/**
 * The tick of the last voice message or System Exclusive. A step after it changes nothing that can be heard.
 * @param midi The file.
 */
export function lastStepTick(midi: BasicMIDI) {
    let last = 0;
    for (const { events } of midi.tracks)
        for (const e of events)
            if (e.statusByte >= MIDIMessageTypes.noteOff)
                last = Math.max(last, e.ticks);
    return last;
}

/**
 * Starts every step of the edit that is due at an event, right before the walk handles it: from here on the edit
 * works with the options of the last one.
 * The changes of a step go in right before the current event, at the step's own tick. The meta events and the
 * System Exclusives at that tick go first (a reset there gets the new values in its setup), so the step waits for
 * the first voice message at its tick or the first event after it. All events before that are at or before the tick,
 * so the track stays sorted. When that event is on an earlier track than such a System Exclusive, the changes go in
 * one tick later, otherwise they would play before it.
 * When such a System Exclusive is the last event of the song, they go in after it (see {@link finishSteps}).
 * @param ctx The edit context.
 * @param e The current event.
 */
export function startSteps(ctx: EditContext, e: MIDIMessage) {
    const { steps } = ctx;
    // The End of Track that ends the song has to stay the last event
    const isPlace =
        e.statusByte >= MIDIMessageTypes.noteOff
            ? e.statusByte < MIDIMessageTypes.systemExclusive
            : e === ctx.scan.lastEvent;
    for (;;) {
        const next =
            ctx.stepIndex + 1 < steps.length
                ? steps[ctx.stepIndex + 1]
                : undefined;
        const isDue = next !== undefined && next.ticks <= e.ticks;
        const pending = ctx.pendingStep;
        if (pending && (isDue || isPlace || e.ticks > pending.ticks)) {
            writeStep(ctx, pending);
            ctx.pendingStep = undefined;
        }
        if (!isDue) {
            // A step that still waits has the tick of this event
            if (
                ctx.pendingStep &&
                e.statusByte === MIDIMessageTypes.systemExclusive
            )
                ctx.pendingSysExTrack = ctx.cursor.track;
            return;
        }
        ctx.stepIndex++;
        ctx.options = next.options;
        ctx.pendingStep = next;
        ctx.pendingSysExTrack = -1;
        setLockOptions(ctx.locks, next.options, ctx.parts.length);
        // A random pan that still waits for a place is no unit anymore once a locked pan turns it off.
        // Every other lock can only change its value, a clear works for the whole song only
        const { openParts, unitOrder } = ctx.locks;
        for (const part of openParts) {
            const { openUnits } = ctx.parts[part];
            if (
                unitOrder[part]?.has("randomPan") !== true &&
                openUnits.delete("randomPan") &&
                openUnits.size === 0
            )
                openParts.delete(part);
        }
    }
}

/**
 * Writes the step that still waits right after the last event of the song, once the walk handled it.
 * @param ctx The edit context.
 */
export function finishSteps(ctx: EditContext) {
    if (!ctx.pendingStep) return;
    writeStep(ctx, ctx.pendingStep);
    ctx.pendingStep = undefined;
}

/**
 * Writes the changes of a step right before the current event (or after the last one), the global options first.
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
    const ticks =
        ctx.pendingSysExTrack > cursor.track ? step.ticks + 1 : step.ticks;
    if (step.setup && hasSetup) {
        // The current event isn't handled yet, so the tracker still has the port before it
        const port = ctx.ports.port(cursor.track);
        cursor.insertInGroup(
            cursor.passed ? cursor.afterIndex : cursor.beforeIndex,
            port,
            ...generateSetup(
                step.setup,
                ticks,
                outputSystem(ctx),
                setupPlacement(ctx, cursor.track, port)
            )
        );
        // Its MIDI Port events can let a part's message wrap on the track
        ctx.locks.routing++;
    }
    const units = [...step.units];
    // The synthesizer reads a User Drum Set at a program change, and the file has none left for a locked patch.
    // Without one the change waits for the file's next program change, or for a patch that gets locked before it
    if (step.setup?.userDrumParams && hasSetup)
        for (const [part, status] of ctx.parts.entries()) {
            if (
                !step.setup.userDrumParams.has(
                    ctx.output.parts[part].userDrumSet
                )
            )
                continue;
            status.rewritesPatch = true;
            if (lockedPatch(ctx.options.channelChanges.get(part)))
                units.push({ part, unit: "patch" });
        }
    cursor.withTicks(ticks, () => {
        for (const { part, unit } of units) {
            // The file may not have the part
            if (
                part < 0 ||
                part >= ctx.parts.length ||
                ctx.parts[part].isFirstNoteOn ||
                // The song ends with its last voice message, another one after it would make it longer
                step.ticks > scan.lastVoiceTick
            )
                continue;
            // The new value can have a place where the one before it had none, so it is tried in any case
            const open = ctx.parts[part].openUnits.get(unit);
            if (open) open.failedRouting = -1;
            openUnit(ctx, part, unit, undefined);
        }
        writeOpenedUnits(ctx, cursor.passed ? "after" : "before");
    });
}
