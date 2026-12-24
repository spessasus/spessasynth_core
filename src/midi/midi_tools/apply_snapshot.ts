import type { BasicMIDI } from "../basic_midi";
import type { SynthesizerSnapshot } from "../../synthesizer/audio_engine/synthesizer_snapshot";
import type { MIDIPatch } from "../../soundbank/basic_soundbank/midi_patch";
import type { MIDIController } from "../enums";
import { SpessaLog } from "../../utils/loggin";
import { BLOCKED_CONTROLLERS } from "./midi_editor/blocked_controllers";
import { CONTROLLER_TABLE_SIZE } from "../../synthesizer/audio_engine/synth_constants";
import type {
    ChannelModification,
    ClearableParameter,
    ModifyMIDIOptions,
    UserDrumModification
} from "./midi_editor/types";
import type { ChannelMIDIParameter } from "../../synthesizer/audio_engine/channel/parameters/midi";
import type { GlobalMIDIParameter } from "../../synthesizer/audio_engine/parameters/midi";
import * as DrumParameterUtils from "../drum_parameter_utils";
import * as BankSelectHacks from "../../utils/bank_select_hacks";

/**
 * Modifies the sequence *in-place* according to the locked presets and controllers in the given snapshot.
 *
 * Note that System Parameters `fineTune` and `keyShift` are passed to the relative tuning parameters of the channels.
 * Only locked MIDI parameters and controllers are applied.
 * The controllers the editor can't lock (data entry, NRPN and RPN, channel mode messages, mono on and poly on)
 * are skipped, with one warning per channel. A locked poly mode parameter is applied, a locked TONE MAP-0 NUMBER is
 * skipped with a warning.
 */
export function applySnapshotInternal(
    midi: BasicMIDI,
    snapshot: SynthesizerSnapshot
) {
    const channels = new Map<number, ClearableParameter<ChannelModification>>();
    const globalKeyShift = snapshot.systemParameters.keyShift;
    const globalFineTune = snapshot.systemParameters.fineTune;
    for (
        let channelNumber = 0;
        channelNumber < snapshot.midiChannels.length;
        channelNumber++
    ) {
        const channelSnapshot = snapshot.midiChannels[channelNumber];
        if (channelSnapshot.systemParameters.isMuted) {
            channels.set(channelNumber, "clear");
            continue;
        }
        // The synth plays only the whole semitones of a key shift, and the editor refuses the rest
        const { systemParameters } = channelSnapshot;
        const keyShift = Math.trunc(systemParameters.keyShift);
        // Drums ignore the global key shift and fine tune. Only the song knows when a part plays drums,
        // So the editor leaves them out
        const melodicKeyShift =
            Math.trunc(systemParameters.keyShift + globalKeyShift) - keyShift;
        let patch: MIDIPatch | undefined;
        if (
            channelSnapshot.systemParameters.presetLock &&
            channelSnapshot.patch
        ) {
            // The lock removes the file's bank selects and TONE MAP-0 NUMBER, so it holds the bank the channel plays
            patch = { ...channelSnapshot.lookupPatch };
            // In XG and GM2 the bank alone selects a drum kit, but the file can be GS or GM.
            // The drum flag gives it the kit of that number there. We can't know the player's sound bank here,
            // So with one that has both XG and GS kits, a GS or GM file plays the GS kit
            if (
                BankSelectHacks.isSystemXG(channelSnapshot.lockedSystem) &&
                BankSelectHacks.isXGDrum(patch.bankMSB)
            ) {
                patch.isGMGSDrum = true;
                // XG has another drum bank than GM2 (127 and 120), so the plain GM2 kits get the one of the file
                if (
                    channelSnapshot.lockedSystem === "gm2" &&
                    patch.bankMSB === 120 &&
                    patch.bankLSB === 0
                )
                    patch.bankMSB = 0;
            }
        }

        const controllers = new Map<MIDIController, number>();
        const refused = new Array<number>();
        for (let ccNumber = 0; ccNumber < CONTROLLER_TABLE_SIZE; ccNumber++) {
            if (!channelSnapshot.lockedControllers[ccNumber]) continue;
            if (BLOCKED_CONTROLLERS.has(ccNumber as MIDIController)) {
                refused.push(ccNumber);
                continue;
            }
            const targetValue = channelSnapshot.midiControllers[ccNumber] >> 7; // Channel controllers are stored as 14 bit values
            controllers.set(ccNumber as MIDIController, targetValue);
        }

        const midiParams = {} as {
            [P in keyof ChannelMIDIParameter]?: ClearableParameter<
                ChannelMIDIParameter[P]
            >;
        };

        for (const [parameter, value] of Object.entries(
            channelSnapshot.midiParameters
        ) as {
            [K in keyof ChannelMIDIParameter]: [K, ChannelMIDIParameter[K]];
        }[keyof ChannelMIDIParameter][]) {
            if (!channelSnapshot.lockedMIDIParameters[parameter]) continue;
            // The editor refuses it, a lock written before the first note comes after the program change it needs
            if (parameter === "toneMap0") {
                SpessaLog.warn(
                    `Channel ${channelNumber} has a locked TONE MAP-0 NUMBER, the editor can't write it, it is skipped.`
                );
                continue;
            }
            // Strange cast, but works?
            midiParams[parameter] = value as never;
        }

        if (refused.length > 0) {
            SpessaLog.warn(
                `Channel ${channelNumber} has locked controllers the editor can't write, they are skipped: ${refused.join(", ")}.`
            );
        }

        channels.set(channelNumber, {
            keyShift,
            melodicKeyShift,
            fineTune: systemParameters.fineTune,
            melodicFineTune: globalFineTune,
            patch,
            controllers,
            midiParams,
            // Drum lock clears all drum edits for every channel
            drumParams: snapshot.systemParameters.drumLock ? "clear" : undefined
        });
    }

    const midiParams: NonNullable<ModifyMIDIOptions["midiParams"]> = {};

    for (const [parameter, value] of Object.entries(
        snapshot.midiParameters
    ) as {
        [K in keyof GlobalMIDIParameter]: [K, GlobalMIDIParameter[K]];
    }[keyof GlobalMIDIParameter][]) {
        if (!snapshot.lockedMIDIParameters[parameter]) continue;
        // A synth locked to GM counts as not locked. The editor can't write GM (it ignores the bank selects
        // And NRPN), so the file is handled like with an unlocked system: its GM resets get the usual fallback.
        // The exported file can sound different from the locked GM playback then,
        // As the file's bank selects and NRPN take effect
        if (parameter === "system" && value === "gm") continue;
        // Strange cast, but works?
        midiParams[parameter] = value as never;
    }

    // User Drum set
    const userDrumParams = new Map<number, UserDrumModification>();
    if (snapshot.systemParameters.userDrumLock) {
        for (
            let drumSetNumber = 0;
            drumSetNumber < snapshot.userDrumSets.length;
            drumSetNumber++
        ) {
            const userDrumSet = snapshot.userDrumSets[drumSetNumber];
            // Changed keys get their values. A key at its default clears the song's own changes,
            // Since the locked synth ignores them too
            const drumSetParams: UserDrumModification = new Map();
            for (let midiNote = 0; midiNote < userDrumSet.length; midiNote++) {
                const param = userDrumSet[midiNote];
                drumSetParams.set(
                    midiNote,
                    DrumParameterUtils.isUserDefault(param, midiNote)
                        ? "clear"
                        : { ...param }
                );
            }
            userDrumParams.set(drumSetNumber, drumSetParams);
        }
    }

    midi.modify([
        {
            ticks: 0,
            change: {
                channels,
                gsReverbParams: snapshot.systemParameters.gsReverbLock
                    ? snapshot.gsReverbProcessor
                    : undefined,
                gsChorusParams: snapshot.systemParameters.gsChorusLock
                    ? snapshot.gsChorusProcessor
                    : undefined,
                gsDelayParams: snapshot.systemParameters.gsDelayLock
                    ? snapshot.gsDelayProcessor
                    : undefined,
                gsEqualizerParams: snapshot.systemParameters.gsEqualizerLock
                    ? snapshot.gsEqualizerProcessor
                    : undefined,
                gsInsertionParams: snapshot.systemParameters.gsInsertionLock
                    ? snapshot.gsInsertionBlock
                    : undefined,
                // XG blocks have dedicated locks mirroring the GS ones.
                xgReverbParams: snapshot.systemParameters.xgReverbLock
                    ? snapshot.xgReverbBlock
                    : undefined,
                xgChorusParams: snapshot.systemParameters.xgChorusLock
                    ? snapshot.xgChorusBlock
                    : undefined,
                xgVariationParams: snapshot.systemParameters.xgVariationLock
                    ? snapshot.xgVariationBlock
                    : undefined,
                xgInsertionParams: snapshot.systemParameters.xgInsertionLock
                    ? new Map(
                          snapshot.xgInsertionBlocks.map(
                              (block, index) => [index, block] as const
                          )
                      )
                    : undefined,
                xgInsertionPartChannels: snapshot.xgInsertionPartChannels,
                xgVariationPartChannel: snapshot.xgVariationPartChannel,
                userDrumParams,
                midiParams
            }
        }
    ]);
}
