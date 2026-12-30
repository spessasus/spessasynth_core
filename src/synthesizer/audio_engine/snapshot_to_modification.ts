import type { SynthesizerSnapshot } from "./synthesizer_snapshot";
import type { ChannelMIDIParameter } from "../../midi/parameters/channel";
import type { GlobalMIDIParameter } from "../../midi/parameters/global";
import type { MIDIPatch } from "../../midi/midi_patch";
import type { MIDIController } from "../../midi/enums";
import type {
    ChannelModification,
    ClearableParameter,
    MIDIModification,
    ModifyMIDIOptions,
    UserDrumModification
} from "../../midi/midi_tools/midi_editor/types";
import { SpessaLog } from "../../utils/loggin";
import { BLOCKED_CONTROLLERS } from "../../midi/midi_tools/midi_editor/blocked_controllers";
import { CONTROLLER_TABLE_SIZE } from "../../midi/midi_constants";
import * as DrumParameterUtils from "../../midi/drum_parameter_utils";
import * as BankSelectHacks from "../../midi/bank_select_hacks";

/**
 * Turns the locked and changed settings of a snapshot into a change for {@link BasicMIDI.modify},
 * so the MIDI file sounds like the synthesizer the snapshot is from.
 *
 * For example, if channel 1 has locked preset on `Drawbar Organ`,
 * the change will remove all program changes for channel 1 and add one before the channel's first note on
 * (and again after every system reset) to change the program to
 * `Drawbar organ` (using bank MSB/LSB and program change).
 * Muted channels are removed from the sequence.
 *
 * > **Warning**
 * >
 * > `fineTune` parameter will be truncated to range -100 to 99 cents.
 * > Overflow will be applied to the `keyShift` parameter.
 * > A fractional `keyShift` is cut to its whole part.
 * > Locked controllers the editor refuses (6, 38, 96-101, 120-127) are skipped with a warning,
 * > and so is a locked `toneMap0`.
 *
 * > **Note**
 * >
 * > System Parameters `fineTune` and `keyShift` are passed to the relative tuning parameters of the channels.
 * > MIDI Parameters are passed directly.
 * > Only locked MIDI parameters and controllers are applied.
 *
 * @param snapshot The snapshot to turn into a change.
 * @returns The change, it starts at tick 0.
 *
 * @example
 *
 * ```ts
 * midi.modify([snapshotToModification(synth.getSnapshot())]);
 * ```
 *
 * @group Synthesizer
 */
export function snapshotToModification(
    snapshot: SynthesizerSnapshot
): MIDIModification {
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

    return {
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
            midiParams,
            // The synthesizer plays a GM song in GS, also with a locked XG effect.
            // Without this, the effect would turn the song into XG
            fallbackReset:
                snapshot.systemParameters.xgReverbLock ||
                snapshot.systemParameters.xgChorusLock ||
                snapshot.systemParameters.xgVariationLock ||
                snapshot.systemParameters.xgInsertionLock
                    ? "gs"
                    : undefined
        }
    };
}
