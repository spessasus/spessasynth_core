import type { MIDIChannel } from "./midi_channel";
import type { SynthesizerPatch } from "../../types";
import type { MIDISystem } from "../../../soundbank/types";
import { GS_USER_DRUM_SET_PROGRAMS } from "../synth_constants";
import { UserDrumSet } from "../user_drum_set";
import { SpessaLog } from "../../../utils/loggin";
import * as DrumParameterUtils from "../../../midi/drum_parameter_utils";
import { ConsoleColors } from "../../../utils/other";
import { MIDIControllers } from "../../../midi/enums";
import {
    applyProgramChange,
    isDefaultDrumPart,
    takesToneMap,
    toneMapPatch
} from "../../../midi/midi_tools/state_tracker/part_rules";

/**
 * Changes the program (preset) of the channel.
 * @param program The program number (0-127) to change to.
 */
export function programChange(this: MIDIChannel, program: number) {
    if (this._systemParameters.presetLock) {
        return;
    }

    const drumMap = applyProgramChange(
        this.patch,
        this.channelSystem,
        this.channel,
        this._midiParameters.drumMap,
        program
    );
    if (drumMap !== this._midiParameters.drumMap)
        this.setMIDIParameter("drumMap", drumMap);
    if (takesToneMap(this.patch))
        this.activeToneMap = this._midiParameters.toneMap0;
    Object.assign(
        this.lookupPatch,
        toneMapPatch(
            this.channelSystem,
            this.patch,
            this.activeToneMap,
            this.lockedControllers[MIDIControllers.bankSelectLSB]
        )
    );
    selectPreset.call(this, this.channelSystem);
}

/**
 * Looks up the preset of the channel's lookup patch and selects it.
 * @param system The MIDI system the patch belongs to.
 */
export function selectPreset(this: MIDIChannel, system: MIDISystem) {
    let preset = this.synthCore.soundBankManager.getPreset(
        this.lookupPatch,
        system,
        isDefaultDrumPart(this.channel)
    );
    if (!preset) {
        preset = this.synthCore.onMissingPreset(this.lookupPatch, system);
        if (!preset) {
            // A channel without a selected preset plays nothing until a later selection finds one (SFe 4.0, section 11.2.3)
            this.preset = undefined;
            // The empty name tells the host there is no preset
            this.synthCore.callEvent("programChange", {
                channel: this.channel,
                bankLSB: this.patch.bankLSB,
                bankMSB: this.patch.bankMSB,
                program: this.patch.program,
                name: "",
                isGMGSDrum: this.patch.isGMGSDrum,
                isDrum: this._drumChannel
            });
            return;
        }
    }

    this.preset = preset;

    // Drums first
    // SC resets drum params on program change
    if (preset.isDrum !== this._drumChannel) {
        this.setDrumFlag(preset.isDrum);
    }
    this.resetDrumParams();

    // Commit changes made to user drums.
    // SCVA does not play drum sounds until the change is sent, even if this patch was selected before then.
    // See the corresponding test in MIDI tests.
    // With the User Drum lock on, the set still gets copied here, the lock only keeps MIDI from editing it.
    if (
        preset.isGMGSDrum &&
        GS_USER_DRUM_SET_PROGRAMS.includes(preset.program)
    ) {
        SpessaLog.info(
            `%cCommitting changes to User Drum Set ${preset.program - 63}!`,
            ConsoleColors.info
        );
        // Purge cache for this preset to cache the new drum voice data
        this.synthCore.purgeCachedPatch(preset);
        // Copy drum param data
        if (preset instanceof UserDrumSet) {
            preset.commit();
            // The drum lock keeps the channel's own drum parameters, like resetDrumParams above
            if (!this.synthCore.systemParameters.drumLock)
                for (let i = 0; i < preset.keyParams.length; i++) {
                    const binding = preset.keyParams[i];
                    DrumParameterUtils.copyInto(binding, this.drumParams[i]);
                    // SC-55 uses 100 cents, SC-88 and above is 50
                    // Refer to source binding and convert the copy to semitones
                    this.drumParams[i].pitchCoarse *=
                        binding.sourceDrumSet === 1 ? 1 : 0.5;
                }
        } else {
            SpessaLog.warn(
                `Current patch should be GS User Drum! Instead found ${preset.name}.`
            );
        }
    }

    reportPreset.call(this, preset);
}

/**
 * Tells the host which preset the channel has now.
 * @param preset The preset.
 */
export function reportPreset(this: MIDIChannel, preset: SynthesizerPatch) {
    // Do not spread the preset as we don't want to copy it entirely.
    this.synthCore.callEvent("programChange", {
        channel: this.channel,
        bankLSB: preset.bankLSB,
        bankMSB: preset.bankMSB,
        program: preset.program,
        name: preset.name,
        isGMGSDrum: preset.isGMGSDrum,
        isDrum: preset.isDrum
    });
}
