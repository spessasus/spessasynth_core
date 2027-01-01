import type {
    ChannelModification,
    GlobalOptions,
    ModifyMIDIOptions
} from "./types";
import { EFFECT_OPTIONS } from "./edit_rules";
import { checkLockedValues } from "./unit_form";
import { checkBlockedControllers } from "./blocked_controllers";
import { checkSetupValues } from "./generate_setup";

/**
 * Checks if the options have new values for an effect of a system.
 * @param options The options.
 * @param system The system.
 * @internal
 */
export function setsEffects(options: GlobalOptions, system: "gs" | "xg") {
    const effects: unknown[] = Object.values(EFFECT_OPTIONS)
        .filter((option) => option.startsWith(system))
        .map((option) => options[option]);
    if (system === "xg")
        effects.push(...(options.xgInsertionParams?.values() ?? []));
    return effects.some((effect) => Boolean(effect) && effect !== "clear");
}

/**
 * Parses the modify options of one step of the edit.
 * @param opts The options in effect in the step.
 * @param all The options of every step. The facts about the whole edit come from them (the requested effects,
 * the GM replacement and the tuning units), so they are the same in every step.
 * @returns The parsed options.
 * @throws Error for GM or `"clear"` as the system, a blocked controller, a key shift that isn't a whole number of semitones,
 * a locked TONE MAP-0 NUMBER, or a locked value that doesn't fit its message.
 */
export function parseEditOptions(
    opts: ModifyMIDIOptions,
    all: readonly ModifyMIDIOptions[]
) {
    const { channels, ...globalOptions } = opts;
    // The types already exclude GM and "clear", this catches JavaScript callers
    if (
        (opts.midiParams?.system as string | undefined) === "gm" ||
        (opts.fallbackReset as string | undefined) === "gm"
    ) {
        throw new Error(
            "GM can't be requested as the system, it ignores the bank selects and NRPN the editor writes."
        );
    }

    if ((opts.midiParams?.system as string | undefined) === "clear")
        throw new Error(
            "The system can't be cleared, the values the editor writes need its resets."
        );

    if (channels) checkBlockedControllers(channels);

    // Track only channels to change here
    const channelChanges = new Map<number, ChannelModification>();
    const clearedChannels = new Set<number>();
    if (channels) {
        for (const [channel, change] of channels) {
            if (change === "clear") {
                clearedChannels.add(channel);
                continue;
            }
            // TONE MAP-0 NUMBER acts at the part's next program change, which comes before the first note.
            // The lock is written at that note, so it would never play
            const toneMap0 = change.midiParams?.toneMap0;
            if (toneMap0 !== undefined && toneMap0 !== "clear")
                throw new Error(
                    `The TONE MAP-0 NUMBER of channel ${channel} can't be locked, lock the patch instead.`
                );
            // The notes move by whole keys, and the other parts on the channel get the difference as a key shift
            if (
                change.keyShift !== undefined &&
                !Number.isSafeInteger(change.keyShift)
            )
                throw new Error(
                    `The key shift of channel ${channel} must be a whole number of semitones, got ${change.keyShift}.`
                );
            channelChanges.set(channel, change);
        }
    }

    const hasXGEffects = all.some((o) => setsEffects(o, "xg"));
    const hasGSEffects = all.some((o) => setsEffects(o, "gs"));

    // Are only xg changes requested?
    const xgOnly = hasXGEffects && !hasGSEffects;

    const options = {
        ...globalOptions,
        channelChanges,
        clearedChannels,
        hasGSEffects,
        hasXGEffects,
        // No step can change it, the key shifts and the whole semitones are the same in all of them
        tuningUnits: [...channelChanges.values()].some((change) => {
            const fineTune = change.midiParams?.fineTune;
            return (
                (change.keyShift ?? 0) !== 0 ||
                (change.melodicKeyShift ?? 0) !== 0 ||
                (change.fineTune ?? 0) !== 0 ||
                (change.melodicFineTune ?? 0) !== 0 ||
                (typeof fineTune === "number" && Math.abs(fineTune) >= 100)
            );
        }),
        // A meaningful GM reset always gets replaced.
        // XG when only XG setups are requested, otherwise they would never be written
        gmReplacement: opts.fallbackReset ?? (xgOnly ? "xg" : "gs")
    };
    // The walk only decides where the locks go, their values are checked once here
    checkLockedValues(options);
    checkSetupValues(globalOptions);
    return options;
}
