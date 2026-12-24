import {
    CONTROLLER_TABLE_SIZE,
    DEFAULT_NRPN,
    DEFAULT_RPN
} from "../../../synthesizer/audio_engine/synth_constants";
import {
    type MIDIController,
    MIDIControllers,
    NonRegisteredParameterTypesMSB
} from "../../enums";

/**
 * An RPN or NRPN selection controller (CC 98 to 101).
 * Not internal: the editor's internal types import it, and their declarations keep the import.
 */
export type ParameterCC =
    | typeof MIDIControllers.registeredParameterMSB
    | typeof MIDIControllers.registeredParameterLSB
    | typeof MIDIControllers.nonRegisteredParameterMSB
    | typeof MIDIControllers.nonRegisteredParameterLSB;

/**
 * An array with the default MIDI controller values.
 * Note that these are 14-bit, requiring a 7-bit shift to the right for 7-bit values!
 *
 * @group Synthesizer.Constants
 */
export const DEFAULT_MIDI_CONTROLLERS: Readonly<Int16Array> = new Int16Array(
    CONTROLLER_TABLE_SIZE
).fill(0);

const setResetValue = (index: MIDIController, v: number) =>
    // @ts-expect-error Only set here!
    (DEFAULT_MIDI_CONTROLLERS[index] = v << 7);

// Values come from Falcosoft MIDI Player
setResetValue(MIDIControllers.mainVolume, 100);
setResetValue(MIDIControllers.balance, 64);
setResetValue(MIDIControllers.expression, 127);
setResetValue(MIDIControllers.pan, 64);

setResetValue(MIDIControllers.filterResonance, 64);
setResetValue(MIDIControllers.releaseTime, 64);
setResetValue(MIDIControllers.attackTime, 64);
setResetValue(MIDIControllers.brightness, 64);

setResetValue(MIDIControllers.decayTime, 64);
setResetValue(MIDIControllers.vibratoRate, 64);
setResetValue(MIDIControllers.vibratoDepth, 64);
setResetValue(MIDIControllers.vibratoDelay, 64);
setResetValue(MIDIControllers.generalPurposeController6, 64);
setResetValue(MIDIControllers.generalPurposeController8, 64);

// GM2, GS and XG all start with a reverb send of 40
setResetValue(MIDIControllers.reverbDepth, 40);

setResetValue(MIDIControllers.registeredParameterLSB, DEFAULT_RPN);
setResetValue(MIDIControllers.registeredParameterMSB, DEFAULT_RPN);
setResetValue(MIDIControllers.nonRegisteredParameterLSB, DEFAULT_NRPN);
setResetValue(MIDIControllers.nonRegisteredParameterMSB, DEFAULT_NRPN);

/**
 * The controllers that Reset All Controllers resets (RP-15).
 * @internal
 */
export const RP_15_RESET_CC_NUMS: MIDIController[] = [
    MIDIControllers.modulationWheel,
    MIDIControllers.expression,
    MIDIControllers.sustainPedal,
    MIDIControllers.portamentoOnOff,
    MIDIControllers.sostenutoPedal,
    MIDIControllers.softPedal,
    MIDIControllers.registeredParameterMSB,
    MIDIControllers.registeredParameterLSB,
    MIDIControllers.nonRegisteredParameterMSB,
    MIDIControllers.nonRegisteredParameterLSB
];

/**
 * The pitch wheel after Reset All Controllers (RP-15): the center.
 * @internal
 */
export const RP_15_PITCH_WHEEL = 8192;

/**
 * The channel pressure after Reset All Controllers (RP-15).
 * @internal
 */
export const RP_15_PRESSURE = 0;

/**
 * A channel reset doesn't replay the controller (CC 6, 84, 98-101). The parameter selection reset writes
 * CC 6 and 98-101, CC 84 keeps its value and only the portamento state resets.
 * @internal
 */
export const CONTROLLER_RESET_SKIP = 0;
/**
 * A channel reset writes the controller without replaying it (CC 120-127, replaying would release notes
 * or flip the mono mode).
 * @internal
 */
export const CONTROLLER_RESET_WRITE = 1;
/**
 * A channel reset replays the controller with its default value.
 * @internal
 */
export const CONTROLLER_RESET_REPLAY = 2;

/**
 * How a channel reset handles a controller.
 * @param controller The controller number.
 * @returns One of the CONTROLLER_RESET constants.
 * @internal
 */
export function channelResetAction(controller: number) {
    if (
        controller >= MIDIControllers.allSoundOff &&
        controller <= MIDIControllers.polyModeOn
    )
        return CONTROLLER_RESET_WRITE;
    switch (controller) {
        case MIDIControllers.portamentoControl:
        case MIDIControllers.dataEntryMSB:
        case MIDIControllers.registeredParameterMSB:
        case MIDIControllers.registeredParameterLSB:
        case MIDIControllers.nonRegisteredParameterMSB:
        case MIDIControllers.nonRegisteredParameterLSB: {
            return CONTROLLER_RESET_SKIP;
        }
        default: {
            return CONTROLLER_RESET_REPLAY;
        }
    }
}

/**
 * Writes a controller into the 14-bit controller table.
 * The data entry LSB (CC 38) is also the lower 7 bits of the data entry (CC 6).
 * The other LSB controllers (CC 33 to 63) are not combined with theirs (SFe 4.0, section 11.3).
 * @param controllers The controller table.
 * @param controller The controller number.
 * @param value The 7-bit value.
 * @internal
 */
export function writeControllerTable(
    controllers: Int16Array,
    controller: MIDIController,
    value: number
) {
    if (controller === MIDIControllers.dataEntryLSB)
        controllers[MIDIControllers.dataEntryMSB] =
            (controllers[MIDIControllers.dataEntryMSB] & 0x3f_80) |
            (value & 0x7f);
    // The value is the top 7 bits. Only the data entry has lower bits, which it keeps
    controllers[controller] = (value << 7) | (controllers[controller] & 0x7f);
}

/**
 * Follows a parameter selection controller (CC 98-101).
 * Selecting a parameter clears the data entry. This is technically not a MIDI behavior,
 * but some MIDI files only send the data entry MSB:
 * https://github.com/spessasus/spessasynth_core/pull/78#discussion_r3233413622
 * The NRPNs of SoundFont 2 keep it, because they use the last LSB, also one from before the selection (section 9.6.1).
 * @param controllers The controller table, with the controller already written.
 * @param controller The controller number.
 * @param isRegistered If the last selected parameter is registered (RPN).
 * @returns If the last selected parameter is registered after this controller.
 * @internal
 */
export function parameterSelectChange(
    controllers: Int16Array,
    controller: MIDIController,
    isRegistered: boolean
) {
    switch (controller) {
        case MIDIControllers.registeredParameterMSB:
        case MIDIControllers.registeredParameterLSB: {
            controllers[MIDIControllers.dataEntryMSB] = 0;
            return true;
        }
        case MIDIControllers.nonRegisteredParameterMSB:
        case MIDIControllers.nonRegisteredParameterLSB: {
            if (
                controllers[MIDIControllers.nonRegisteredParameterMSB] >> 7 !==
                NonRegisteredParameterTypesMSB.SF2
            )
                controllers[MIDIControllers.dataEntryMSB] = 0;
            return false;
        }
        default: {
            return isRegistered;
        }
    }
}

/**
 * The controllers that select an RPN or an NRPN: the MSB, then the LSB.
 * @param isRegistered If it is an RPN.
 * @internal
 */
export function selectionControllers(isRegistered: boolean) {
    return isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
}

/**
 * The selected parameter number.
 * @param controllers The controller table.
 * @param isRegistered If the last selected parameter is registered (RPN).
 * @returns The 14-bit RPN or NRPN number (MSB << 7 | LSB).
 * @internal
 */
export function selectedParameter(
    controllers: Readonly<Int16Array>,
    isRegistered: boolean
) {
    return isRegistered
        ? controllers[MIDIControllers.registeredParameterMSB] |
              (controllers[MIDIControllers.registeredParameterLSB] >> 7)
        : controllers[MIDIControllers.nonRegisteredParameterMSB] |
              (controllers[MIDIControllers.nonRegisteredParameterLSB] >> 7);
}

/**
 * Resets the parameter selection: the RPN and NRPN defaults (null) and no data entry.
 * @param controllers The controller table.
 * @returns If the last selected parameter is registered (always true).
 * @internal
 */
export function resetParameterSelection(controllers: Int16Array) {
    controllers[MIDIControllers.nonRegisteredParameterLSB] = DEFAULT_NRPN << 7;
    controllers[MIDIControllers.nonRegisteredParameterMSB] = DEFAULT_NRPN << 7;
    controllers[MIDIControllers.registeredParameterLSB] = DEFAULT_RPN << 7;
    controllers[MIDIControllers.registeredParameterMSB] = DEFAULT_RPN << 7;
    controllers[MIDIControllers.dataEntryMSB] = 0;
    controllers[MIDIControllers.dataEntryLSB] = 0;
    return true;
}
