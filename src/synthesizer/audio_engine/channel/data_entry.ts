import { ConsoleColors } from "../../../utils/other";
import type { MIDIChannel } from "./midi_channel";
import type { GeneratorType } from "../../../soundbank/basic_soundbank/generator_types";
import {
    type MIDIController,
    MIDIControllers,
    NonRegisteredParameterTypesMSB,
    RegisteredParameterTypes
} from "../../../midi/enums";
import {
    analyzeNRPN,
    analyzeRPN
} from "../../../midi/midi_tools/midi_utils/midi_utils";
import { SpessaLog } from "../../../utils/loggin";
import { handleAWE32NRPN } from "./awe32_nrpn";
import { selectedParameter } from "../../../midi/midi_tools/state_tracker/controller_rules";
import { acceptsNRPNDataEntry } from "../../../midi/midi_tools/state_tracker/part_rules";

/**
 * Executes a data entry change for the current channel.
 * @param controller The data entry controller that was received, CC 6 or CC 38.
 */
export function dataEntry(this: MIDIChannel, controller: MIDIController) {
    // Stored in cc table as 14-bit
    const dataValue = this._midiControllers[MIDIControllers.dataEntryMSB];

    // RPN Handling
    if (this.lastParameterIsRegistered) {
        const rpn = selectedParameter(this._midiControllers, true);
        const message = analyzeRPN(this.channel, rpn, dataValue);
        if (message.type === "Channel MIDI Param") {
            this.setMIDIParameter(message.parameter, message.value);
            SpessaLog.coolInfo(
                `${message.parameter} for ${this.channel}`,
                message.value
            );
        } else if (rpn !== RegisteredParameterTypes.resetParameters)
            unrecognized(`RPN for ${this.channel}`, rpn, dataValue);
        return;
    }

    // NRPN Handling
    const nrpn = selectedParameter(this._midiControllers, false);
    const parameterCoarse = nrpn >> 7;
    const parameterFine = nrpn & 0x7f;
    if (!acceptsNRPNDataEntry(this.channelSystem, nrpn, controller)) return;
    // Skip drums early
    if (
        this.synthCore.systemParameters.drumLock &&
        parameterCoarse >= NonRegisteredParameterTypesMSB.drumPitch &&
        parameterCoarse <= NonRegisteredParameterTypesMSB.drumVariation
    )
        return;
    if (parameterCoarse === NonRegisteredParameterTypesMSB.awe32) {
        handleAWE32NRPN.call(this, parameterFine, dataValue);
        return;
    }
    if (parameterCoarse === NonRegisteredParameterTypesMSB.SF2) {
        // Sf spec:
        // Note that NRPN Select LSB greater than 100 are for setup only, and should not be used on their own to select a
        // Generator parameter.
        if (parameterFine <= 100)
            this.setGeneratorOffset(
                this.sf2NRPNGeneratorLSB as GeneratorType,
                dataValue - 8192
            );
        return;
    }
    const message = analyzeNRPN(
        this.channel,
        nrpn,
        dataValue,
        /**
         * https://github.com/spessasus/spessasynth_core/pull/58#issuecomment-3893343073
         * it's actually 50 cents! (not for XG though)
         * also if SC-55 preset is explicitly requested (MAP1 - LSB 1), it's 100 cents as well!
         */
        this.channelSystem === "xg" || this.patch.bankLSB === 1 ? 1 : 0.5
    );
    switch (message.type) {
        default: {
            unrecognized(`NRPN for ${this.channel}`, nrpn, dataValue);
            return;
        }

        // Part parameters, they affect the controllers as we have default modulators for those
        case "Controller Change": {
            const { controller, value } = message;
            const isVibrato =
                controller === MIDIControllers.vibratoRate ||
                controller === MIDIControllers.vibratoDepth ||
                controller === MIDIControllers.vibratoDelay;
            const isCustomVibrato =
                isVibrato &&
                this.synthCore.systemParameters.customVibrato &&
                !this.matrix.active;
            const parameterLock =
                this._systemParameters.nrpnParamLock ??
                this.synthCore.systemParameters.nrpnParamLock;
            // The lock leaves the vibrato controllers alone
            if (parameterLock && (isCustomVibrato || !isVibrato)) return;
            if (!isCustomVibrato) {
                this.controllerChange(controller, value);
                SpessaLog.coolInfo(
                    `Controller ${controller} for ${this.channel}`,
                    value
                );
                return;
            }
            /*
            A note on this vibrato.
            This is a completely custom vibrato, with its own oscillator and parameters.
            It is disabled by default via a system parameter, and when enabled,
            it only activates when one of the NRPN messages changing it is received
            and stays on until the next system-reset.

            It was implemented very early in SpessaSynth's development,
            because I wanted support for Touhou MIDIs :-)
             */
            if (value === 64) return;
            this.addDefaultVibrato();
            if (controller === MIDIControllers.vibratoRate)
                this.customVibrato.rate = (value / 64) * 8;
            else if (controller === MIDIControllers.vibratoDepth)
                this.customVibrato.depth = value / 2;
            else this.customVibrato.delay = value / 64 / 3;
            SpessaLog.info(
                `Custom vibrato for ${this.channel}:`,
                this.customVibrato
            );
            return;
        }

        case "Channel Drum Setup": {
            const { key, parameter, value } = message;
            // @ts-expect-error The value has the type of its parameter
            this.drumParams[key][parameter] = value;
            SpessaLog.coolInfo(
                `Drum ${key} ${parameter} for ${this.channel}`,
                value
            );
            return;
        }
    }
}

/**
 * Logs a parameter that has no meaning here.
 */
function unrecognized(what: string, parameter: number, dataValue: number) {
    SpessaLog.info(
        `%cUnrecognized ${what}: %c0x${parameter.toString(16)}%c data value: %c${dataValue}`,
        ConsoleColors.warn,
        ConsoleColors.unrecognized,
        ConsoleColors.warn,
        ConsoleColors.value
    );
}
