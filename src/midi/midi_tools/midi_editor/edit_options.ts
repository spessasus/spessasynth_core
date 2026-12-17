import type { ChannelModification, ModifyMIDIOptions } from "./types";
import { checkLockedValues } from "./write_for_part";
import { checkBlockedControllers } from "./blocked_controllers";

/**
 * Parses the modify options once for the whole edit.
 * @param opts The modify options.
 * @returns The parsed options.
 * @throws Error for GM as the system, a blocked controller, or a locked value that doesn't fit its message.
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
            if (ch === "clear") clearedChannels.add(channel);
            else channelChanges.set(channel, ch);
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
        // A meaningful GM reset always gets replaced.
        // XG when only XG setups are requested, otherwise they would never be written
        gmReplacement: opts.fallbackReset ?? (xgOnly ? "xg" : "gs")
    };
    // The walk only decides where the locks go, their values are checked once here
    checkLockedValues(options);
    return options;
}
