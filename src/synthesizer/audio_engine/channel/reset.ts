import { CONTROLLER_TABLE_SIZE } from "../synth_constants";
import type { MIDIController } from "../../../midi/enums";
import {
    channelResetAction,
    CONTROLLER_RESET_SKIP,
    CONTROLLER_RESET_WRITE,
    DEFAULT_MIDI_CONTROLLERS,
    resetParameterSelection,
    RP_15_PITCH_WHEEL,
    RP_15_PRESSURE,
    RP_15_RESET_CC_NUMS
} from "../../../midi/midi_tools/state_tracker/controller_rules";
import {
    defaultPortamentoNote,
    defaultRxPort,
    isProtectedDrumPart,
    PART_RESET_PARAMETERS
} from "../../../midi/midi_tools/state_tracker/part_rules";
import { MELODIC_MAP } from "../../../midi/midi_tools/sysex_data";
import { ModulatorControllerSources } from "../../../soundbank/enums";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import type { MIDIChannel } from "./midi_channel";

/**
 * Default reverb level for each drum instrument.
 *
 * @group Synthesizer.Drum Sets
 */
export const DEFAULT_DRUM_REVERB = new Int8Array(128).fill(127);
// Kicks have no reverb
DEFAULT_DRUM_REVERB[35] = 0;
DEFAULT_DRUM_REVERB[36] = 0;

/**
 * Reset all controllers for channel.
 * This will reset all controllers to their default values,
 * except for the locked controllers.
 * @param sendCCEvents If controller change events should be emitted for the reset controllers.
 * @param clearToneMap If the TONE MAP-0 NUMBER in effect goes back to its default too. The MIDI resets keep it.
 */
export function resetChannelInternal(
    this: MIDIChannel,
    sendCCEvents = true,
    clearToneMap = false
) {
    // Reset MIDI controllers
    for (let cc = 0; cc < CONTROLLER_TABLE_SIZE; cc++) {
        if (this.lockedControllers[cc]) {
            // Was not reset so restore the value
            this.synthCore.callEvent("controllerChange", {
                channel: this.channel,
                controller: cc as MIDIController,
                value: this._midiControllers[cc] >> 7
            });
            continue;
        }
        const resetValue = DEFAULT_MIDI_CONTROLLERS[cc];
        if (this._midiControllers[cc] === resetValue) continue;
        const action = channelResetAction(cc);
        if (action === CONTROLLER_RESET_SKIP) continue;
        if (action === CONTROLLER_RESET_WRITE) {
            // The channel mode messages are not replayed, the mode itself is reset below
            this._midiControllers[cc] = resetValue;
            // Still tell the host, so it does not keep showing the old value
            if (sendCCEvents)
                this.synthCore.callEvent("controllerChange", {
                    channel: this.channel,
                    controller: cc as MIDIController,
                    value: resetValue >> 7
                });
            continue;
        }
        this.controllerChange(
            cc as MIDIController,
            resetValue >> 7,
            sendCCEvents
        );
    }

    // Reset Poly pressure
    this.polyPressures.fill(0);

    // A locked Rx channel also keeps the port it listens to
    if (!this.lockedMIDIParameters.rxChannel)
        this.rxPort = defaultRxPort(this.channel);
    // Reset MIDI parameters (locked will remain in place)
    for (const parameter of PART_RESET_PARAMETERS)
        this.resetMIDIParameter(parameter);
    // Before the program change below, which uses it.
    // A MIDI reset keeps the TONE MAP-0 NUMBER in effect and drops a received one that no program change used yet
    // (verified on 88emu). Setting it sends the kept value after the reset event, which hosts take as all defaults
    if (clearToneMap) this.activeToneMap = 0;
    if (this.activeToneMap !== 0 || this._midiParameters.toneMap0 !== 0)
        this.setMIDIParameter("toneMap0", this.activeToneMap);

    // Reset various other things
    this.octaveTuning.fill(0);

    // Reset portamento
    this.lastPortamentoNote = defaultPortamentoNote(this.channelSystem);
    // A pending CC 84 glide should not survive the reset
    this.portamentoForce = false;

    this.resetDrumParams();
    this.resetGeneratorOverrides();
    this.resetGeneratorOffsets();
    this.matrix.reset();
    this.sf2NRPNGeneratorLSB = 0;
    this.playingNotes.fill(false);
    this.lastMonoNote = -1;
    this.xgInsertionAssigned = false;
    this.resetVibratoParams();

    // Reset Parameters (do not emit controller change)
    // We reset them here since in the loop, the data entries would come before params
    this.lastParameterIsRegistered = resetParameterSelection(
        this._midiControllers
    );

    // Reset program: default bank, program 0,
    // Drums only on every 16th channel 10, unless the drum map is locked.
    const isDrum =
        this._midiParameters.drumMap !== MELODIC_MAP ||
        isProtectedDrumPart(this.channelSystem, this.channel);
    this.setBankMSB(BankSelectHacks.getDefaultBank(this.channelSystem));
    this.setBankLSB(0);
    this.programChange(0);
    this.setDrums(isDrum);
    // The drums above select a bank too in XG and GM2, so a locked bank goes in last
    if (this.restoreLockedBank()) this.programChange(0);
}

/**
 * https://amei.or.jp/midistandardcommittee/Recommended_Practice/e/rp15.pdf
 * Reset controllers according to RP-15 Recommended Practice.
 *
 * From the PDF:
 * Upon receipt of Reset All Controllers message (Controller #121) the following actions are taken
 *  for the specified MIDI channel:
 *  Set Expression (#11) to 127.
 *  Set Modulation (#1) to 0.
 *  Set Pedals (#64, #65, #66, #67) to 0.
 *  Set Registered and Non-registered parameter number LSB and MSB
 *  (#98-#101) to null value (127)
 *  Set pitch bender to center (64/0)
 *  Reset channel pressure to 0
 *  Reset polyphonic pressure for all notes to 0.
 *  Do NOT reset Bank Select (#0/#32)
 *  Do NOT reset Volume (#7)
 *  Do NOT reset Pan (#10)
 *  Do NOT reset Program Change.
 *  Do NOT reset Effect Controllers (#91-#95)
 *  Do NOT reset Sound Controllers
 *  (#70-#79)
 *  Do NOT reset other channel mode messages (#120-#127).
 *  Do NOT reset registered or non-registered parameters.
 *  Any other controllers that a device can respond to should be set to 0, or the behavior should
 *  be specified and/or documented. If the manufacturer does not want the Reset All Controllers
 *  message to affect a particular controller, that is also permissible, as long as the behavior is
 *  documented.
 *
 *  Note:
 *  GS/XG only reset the specified CCs above.
 */
export function resetRP15(this: MIDIChannel) {
    this.pitchWheel(RP_15_PITCH_WHEEL);
    this.setMIDIParameter("pressure", RP_15_PRESSURE);

    for (const resetCC of RP_15_RESET_CC_NUMS) {
        const resetValue = DEFAULT_MIDI_CONTROLLERS[resetCC];
        if (
            resetValue !== this._midiControllers[resetCC] &&
            !this.lockedControllers[resetCC]
        ) {
            this.controllerChange(resetCC, resetValue >> 7);
        }
    }
    // Reset polyphonic pressure for all notes to 0
    this.polyPressures.fill(0);
    this.computeModulatorsAll(0, ModulatorControllerSources.polyPressure);
}
