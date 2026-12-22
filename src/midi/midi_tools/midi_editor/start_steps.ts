import type { MIDIMessage } from "../../midi_message";
import type { EditContext } from "./types";
import { type LockUnit, setLockOptions } from "./lock_units";

/**
 * Starts every step of the edit that is due at an event, right before the walk handles it: from here on the edit
 * works with the options of the last one.
 * @param ctx The edit context.
 * @param e The current event.
 */
export function startSteps(ctx: EditContext, e: MIDIMessage) {
    const { steps } = ctx;
    while (
        ctx.stepIndex + 1 < steps.length &&
        steps[ctx.stepIndex + 1].ticks <= e.ticks
    ) {
        ctx.stepIndex++;
        ctx.options = steps[ctx.stepIndex].options;
        setLockOptions(ctx.locks, ctx.options, ctx.parts.length);
        closeClearedUnits(ctx);
    }
}

/**
 * Takes out the open units that the options don't lock any more, a clear has no value for them to wait with.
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
            // A map's drum setup opens a single drum parameter (see mapDrumWriteBacks)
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
