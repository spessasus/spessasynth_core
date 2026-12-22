import type { ChannelModification, ModifyMIDIOptions } from "./types";
import { checkLockedValues } from "./write_for_part";
import { checkBlockedControllers } from "./blocked_controllers";
import { checkSetupValues } from "./generate_setup";

/**
 * Checks if an effect option has new values.
 * @param effect The option.
 */
function isSet(effect: unknown) {
    return Boolean(effect) && effect !== "clear";
}

/**
 * Checks if the options set an XG effect.
 * @param options The options.
 * @internal
 */
export function setsXGEffects(options: Omit<ModifyMIDIOptions, "channels">) {
    return (
        isSet(options.xgReverbParams) ||
        isSet(options.xgChorusParams) ||
        isSet(options.xgVariationParams) ||
        [...(options.xgInsertionParams?.values() ?? [])].some((p) => isSet(p))
    );
}

/**
 * Parses the modify options of one step of the edit.
 * @param opts The options in effect in the step.
 * @param all The options of every step. The facts about the whole edit come from them (the requested effects,
 * the GM replacement and the tuning units), so they are the same in every step.
 * @returns The parsed options.
 * @throws Error for GM as the system, a blocked controller, a key shift that isn't a whole number of semitones,
 * a locked TONE MAP-0 NUMBER, or a locked value that doesn't fit its message.
 */
export function parseEditOptions(
    opts: ModifyMIDIOptions,
    all: readonly ModifyMIDIOptions[] = [opts]
) {
    const { channels, ...globalOptions } = opts;
    // The types already exclude GM, this catches JavaScript callers
    if (
        (opts.midiParams?.system as string | undefined) === "gm" ||
        (opts.fallbackReset as string | undefined) === "gm"
    ) {
        throw new Error(
            "GM can't be requested as the system, it ignores the bank selects and NRPN the editor writes."
        );
    }

    if (channels) checkBlockedControllers(channels);

    // Track only channels to change here
    const channelChanges = new Map<number, ChannelModification>();
    const clearedChannels = new Set<number>();
    if (channels) {
        for (const [channel, ch] of channels) {
            if (ch === "clear") {
                clearedChannels.add(channel);
                continue;
            }
            // TONE MAP-0 NUMBER acts at the part's next program change, which comes before the first note the lock
            // Is written at, so a lock would never play
            const toneMap0 = ch.midiParams?.toneMap0;
            if (toneMap0 !== undefined && toneMap0 !== "clear")
                throw new Error(
                    `The TONE MAP-0 NUMBER of channel ${channel} can't be locked, lock the patch instead.`
                );
            // The notes move by whole keys, and the other parts on the channel get the difference as a key shift
            if (ch.keyShift !== undefined && !Number.isSafeInteger(ch.keyShift))
                throw new Error(
                    `The key shift of channel ${channel} must be a whole number of semitones, got ${ch.keyShift}.`
                );
            channelChanges.set(channel, ch);
        }
    }

    const hasXGEffects = all.some((o) => setsXGEffects(o));
    const hasGSEffects = all.some(
        (o) =>
            isSet(o.gsReverbParams) ||
            isSet(o.gsChorusParams) ||
            isSet(o.gsDelayParams) ||
            isSet(o.gsEqualizerParams) ||
            isSet(o.gsInsertionParams)
    );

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
                (change.fineTune ?? 0) !== 0 ||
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
