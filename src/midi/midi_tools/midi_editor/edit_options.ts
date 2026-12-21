import type { ChannelModification, ModifyMIDIOptions } from "./types";
import { checkLockedValues } from "./write_for_part";
import { checkBlockedControllers } from "./blocked_controllers";

/**
 * Parses the modify options once for the whole edit.
 * @param opts The modify options.
 * @returns The parsed options.
 * @throws Error for GM as the system, a blocked controller, a key shift that isn't a whole number of semitones,
 * a locked TONE MAP-0 NUMBER, or a locked value that doesn't fit its message.
 */
export function parseEditOptions(opts: ModifyMIDIOptions) {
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

    const hasXGEffects =
        (Boolean(opts.xgReverbParams) && opts.xgReverbParams !== "clear") ||
        (Boolean(opts.xgChorusParams) && opts.xgChorusParams !== "clear") ||
        (Boolean(opts.xgVariationParams) &&
            opts.xgVariationParams !== "clear") ||
        [...(opts.xgInsertionParams?.values() ?? [])].some(
            (p) => p !== "clear"
        );
    const hasGSEffects =
        (Boolean(opts.gsReverbParams) && opts.gsReverbParams !== "clear") ||
        (Boolean(opts.gsChorusParams) && opts.gsChorusParams !== "clear") ||
        (Boolean(opts.gsDelayParams) && opts.gsDelayParams !== "clear") ||
        (Boolean(opts.gsEqualizerParams) &&
            opts.gsEqualizerParams !== "clear") ||
        (Boolean(opts.gsInsertionParams) && opts.gsInsertionParams !== "clear");

    // Are only xg changes requested?
    const xgOnly = hasXGEffects && !hasGSEffects;

    const options = {
        ...globalOptions,
        channelChanges,
        clearedChannels,
        hasGSEffects,
        hasXGEffects,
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
    return options;
}
