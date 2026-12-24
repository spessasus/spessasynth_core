import type { MIDIPatch } from "../../../soundbank/basic_soundbank/midi_patch";
import type { MIDISystem } from "../../../soundbank/types";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import { MIDIControllers } from "../../enums";
import { MIDIMessage } from "../../midi_message";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { DrumParameter } from "../../types";
import {
    CHANNEL_MESSAGE_PARAMETERS,
    PartControllerAddressMap
} from "../sysex_data";
import type {
    ChannelModification,
    ClearableParameter,
    EditOptions
} from "./types";
import {
    canWriteRxLock,
    controllerOfUnit,
    drumKeyOfUnit,
    drumOption,
    lockedPatch,
    type LockUnit,
    unitsOf
} from "./lock_units";
import { patchSelection } from "./part_status";

/**
 * A message for one part, built for an address: a channel for its channel message, a part for its System Exclusive.
 */
type PartMessage = (
    address: { channel: number } | { part: number }
) => AnalyzedMessage.Encodable;

/**
 * The systems a message has a part System Exclusive in, a defined value for each one.
 */
interface SysExForms {
    readonly gs?: unknown;
    readonly xg?: unknown;
}

const GS_AND_XG = { gs: true, xg: true } as const;

// The part System Exclusives of the channel MIDI parameters in the encoder.
// The XG part has no fine tune, tone map or pitch offset fine, and the pressure and the pitch wheel are channel messages only
const PARAMETER_SYSEX: Record<keyof ChannelMIDIParameter, SysExForms> = {
    pressure: {},
    pitchWheel: {},
    pitchWheelRange: GS_AND_XG,
    modulationDepth: GS_AND_XG,
    rxChannel: GS_AND_XG,
    polyMode: GS_AND_XG,
    keyShift: GS_AND_XG,
    fineTune: { gs: true },
    randomPan: GS_AND_XG,
    assignMode: GS_AND_XG,
    efxAssign: { gs: true },
    eqEnabled: { gs: true },
    cc1: GS_AND_XG,
    cc2: GS_AND_XG,
    drumMap: GS_AND_XG,
    velocitySenseDepth: GS_AND_XG,
    velocitySenseOffset: GS_AND_XG,
    dryLevel: { xg: true },
    toneMap0: { gs: true },
    pitchOffsetFine: { gs: true }
};

/**
 * The system of the part System Exclusive the encoder writes for a system, picked like `fromAnalyzedMessage` does:
 * the system's own form, otherwise the GS one, then the XG one.
 * @param system The system the editor writes for.
 * @param forms The forms the message has (an entry of `PartControllerAddressMap` works too).
 */
function sysExSystemOf(system: MIDISystem, forms: SysExForms) {
    if (system === "xg" && forms.xg !== undefined) return "xg";
    if (forms.gs !== undefined) return "gs";
    return forms.xg === undefined ? undefined : "xg";
}

/**
 * How a lock unit is written.
 * @internal
 */
export interface UnitForm {
    /**
     * The messages.
     */
    readonly messages: PartMessage[];
    /**
     * If they are channel messages, otherwise they are part System Exclusives only.
     */
    readonly hasChannelForm: boolean;
    /**
     * The system of their part System Exclusives, undefined if they have none.
     */
    readonly sysEx: "gs" | "xg" | undefined;
    /**
     * If it is the part's own value from the file and not a lock of the options (a fine tune or key shift unit of a
     * part without that option, see tuningUnitValue). It never goes on a channel the part shares, not even at the
     * first note: the other parts there would get this part's value in place of theirs.
     */
    readonly unlocked?: boolean;
    /**
     * Builds the part System Exclusives in place of the encoder, for a message it doesn't write (the GS tone number).
     * @param devicePort The device port they are sent from, which addresses the part.
     * @param ticks The tick of the messages.
     */
    readonly partSysEx?: (devicePort: number, ticks: number) => MIDIMessage[];
}

/**
 * The messages of a fine tune or key shift unit (see tuningUnitValue).
 * @param unit The unit.
 * @param value The fine tune in cents or the key shift in semitones.
 * @param system The system the editor writes for.
 * @param unlocked If the value is the part's own one from the file, not a lock of the options (see UnitForm).
 * @internal
 */
export function tuningForm(
    unit: "fineTune" | "keyShift",
    value: number,
    system: MIDISystem,
    unlocked: boolean
): UnitForm {
    return {
        messages: [
            (address) =>
                ({
                    type: "Channel MIDI Param",
                    ...address,
                    parameter: unit,
                    value
                }) as AnalyzedMessage.ChannelMIDIParam
        ],
        hasChannelForm: true,
        // The encoder would write the GS fine tune for XG
        sysEx:
            unit === "fineTune" && system === "xg"
                ? undefined
                : sysExSystemOf(system, PARAMETER_SYSEX[unit]),
        unlocked
    };
}

/**
 * The message of one locked drum parameter of a key.
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @param value The locked value.
 */
function drumMessage(
    key: number,
    parameter: keyof DrumParameter,
    value: DrumParameter[keyof DrumParameter]
) {
    return (address: Parameters<PartMessage>[0]) =>
        ({
            type: "Channel Drum Setup",
            // Drum setups are channel messages only (NRPN), it is never built for a part
            ...address,
            key,
            parameter,
            value
        }) as AnalyzedMessage.ChannelDrumSetup;
}

/**
 * The messages of a lock unit other than the kit, the fine tune and the key shift, worked out from the options.
 * @param change The part's options.
 * @param part The part.
 * @param unit The unit.
 * @param system The system the editor writes for.
 * @returns The form, or undefined when the unit writes nothing.
 * @internal
 */
export function unitForm(
    change: ChannelModification,
    part: number,
    unit: Exclude<LockUnit, "patch" | "fineTune" | "keyShift">,
    system: MIDISystem
): UnitForm | undefined {
    switch (unit) {
        case "drums": {
            const drums = change.drumParams;
            if (!drums || drums === "clear") return undefined;
            const messages = new Array<PartMessage>();
            for (const [key, noteParams] of drums) {
                // Note cleared
                if (noteParams === "clear") continue;
                for (const [parameter, value] of Object.entries(noteParams) as {
                    [P in keyof DrumParameter]: [
                        P,
                        ClearableParameter<DrumParameter[P]>
                    ];
                }[keyof DrumParameter][]) {
                    // Parameter cleared
                    if (value === "clear" || value === undefined) continue;
                    messages.push(drumMessage(key, parameter, value));
                }
            }
            if (messages.length === 0) return undefined;
            return {
                messages,
                hasChannelForm: true,
                sysEx: undefined
            };
        }

        case "rx": {
            const value = change.midiParams?.rxChannel;
            if (value === undefined || value === "clear") return undefined;
            const xg = system === "xg";
            const messages = new Array<PartMessage>();
            // GS picks the port of the group with RX PORT first, then writes the receive channel as a channel on it.
            // XG counts the receive channel in the group, it needs no port.
            // The part listens to its own port in the output before this.
            // The editor drops the file's RX PORT for it and a reset brings the port back
            if (!xg && value !== -1 && value >> 4 !== part >> 4)
                messages.push(() => ({
                    type: "Channel MIDI Param",
                    part,
                    parameter: "rxPort",
                    value: value >> 4
                }));
            messages.push(() => ({
                type: "Channel MIDI Param",
                part,
                parameter: "rxChannel",
                value: value === -1 || xg ? value : value % 16,
                relative: !xg
            }));
            return {
                messages,
                hasChannelForm: false,
                sysEx: xg ? "xg" : "gs"
            };
        }
    }
    const drumKey = drumKeyOfUnit(unit);
    if (drumKey) {
        const { key, parameter } = drumKey;
        const value = drumOption(change.drumParams, key, parameter);
        if (value === undefined || value === "clear") return undefined;
        return {
            messages: [drumMessage(key, parameter, value)],
            hasChannelForm: true,
            sysEx: undefined
        };
    }
    const cc = controllerOfUnit(unit);
    if (cc !== undefined) {
        const value = change.controllers?.get(cc);
        if (value === undefined || value === "clear") return undefined;
        const address = PartControllerAddressMap[cc];
        return {
            messages: [
                (address) => ({
                    type: "Controller Change",
                    ...address,
                    controller: cc,
                    value
                })
            ],
            hasChannelForm: true,
            // A part pan of 0 is random pan
            sysEx:
                !address || (cc === MIDIControllers.pan && value === 0)
                    ? undefined
                    : sysExSystemOf(system, address)
        };
    }
    const parameter = unit as Exclude<
        keyof ChannelMIDIParameter,
        "drumMap" | "rxChannel" | "fineTune" | "keyShift"
    >;
    const value = change.midiParams?.[parameter];
    if (value === undefined || value === "clear") return undefined;
    // The System Exclusives have a smaller range than the channel messages
    const fitsSysEx =
        (parameter !== "pitchWheelRange" ||
            (Number.isSafeInteger(value) &&
                (value as number) >= 0 &&
                (value as number) <= 24)) &&
        (parameter !== "modulationDepth" ||
            Math.round((value as number) / 5) <= (system === "xg" ? 40 : 0x7f));
    return {
        messages: [
            (address) =>
                ({
                    type: "Channel MIDI Param",
                    ...address,
                    parameter,
                    value
                }) as AnalyzedMessage.ChannelMIDIParam
        ],
        // Random pan on has no channel message
        hasChannelForm:
            CHANNEL_MESSAGE_PARAMETERS.has(parameter) &&
            !(parameter === "randomPan" && value),
        sysEx: fitsSysEx
            ? sysExSystemOf(system, PARAMETER_SYSEX[parameter])
            : undefined
    };
}

/**
 * The message of a channel MIDI parameter that only a part System Exclusive sets.
 * @param part The part.
 * @param parameter The parameter.
 * @param value The value.
 * @param system The system the editor writes for.
 * @internal
 */
export function parameterForm(
    part: number,
    parameter: "drumMap" | "toneMap0",
    value: number,
    system: MIDISystem
): UnitForm {
    return {
        messages: [
            () => ({ type: "Channel MIDI Param", part, parameter, value })
        ],
        hasChannelForm: false,
        sysEx: sysExSystemOf(system, PARAMETER_SYSEX[parameter])
    };
}

/**
 * The two bank selects.
 * @param bank The bank.
 * @internal
 */
export function bankMessages(bank: {
    readonly bankMSB: number;
    readonly bankLSB: number;
}): PartMessage[] {
    return [
        (address) => ({
            type: "Controller Change",
            ...address,
            controller: MIDIControllers.bankSelect,
            value: bank.bankMSB
        }),
        (address) => ({
            type: "Controller Change",
            ...address,
            controller: MIDIControllers.bankSelectLSB,
            value: bank.bankLSB
        })
    ];
}

/**
 * The bank selects and the program change of a patch.
 * @param part The part.
 * @param patch The patch.
 * @param sysEx The system of the part System Exclusives. XG has a message for each value. GS has the tone number for the
 * bank MSB with the program, and the TONE MAP NUMBER for the bank LSB, which works like CC 32 right before the tone
 * number (verified on 88emu).
 * @param needsLSB If the part has another bank LSB, otherwise the GS tone number is enough.
 * @internal
 */
export function patchForm(
    part: number,
    patch: MIDIPatch,
    sysEx: "gs" | "xg",
    needsLSB: boolean
): UnitForm {
    const banks = bankMessages(patch);
    return {
        messages: [
            ...banks,
            (address) => ({
                type: "Program Change",
                ...address,
                value: patch.program
            })
        ],
        hasChannelForm: true,
        sysEx,
        partSysEx:
            sysEx === "gs"
                ? (devicePort, ticks) => [
                      ...(needsLSB
                          ? MIDIUtils.fromAnalyzedMessage(banks[1]({ part }), {
                                ticks,
                                preferredSystem: "gs",
                                port: devicePort
                            })
                          : []),
                      MIDIMessage.systemExclusive(
                          ticks,
                          MIDIUtils.gsToneNumber(
                              part,
                              devicePort,
                              patch.bankMSB,
                              patch.program
                          )
                      )
                  ]
                : undefined
    };
}

/**
 * Checks that every locked value fits its message, once when the options are parsed. Each unit is encoded for the
 * part's own channel, or as part System Exclusives from the part's own port when it has no channel message.
 * @param options The edit options.
 * @throws Error if a locked value does not fit its message.
 * @internal
 */
export function checkLockedValues(options: EditOptions) {
    const requested = options.midiParams?.system;
    for (const [part, change] of options.channelChanges)
        for (const unit of unitsOf(options, part)) {
            const system =
                requested === undefined || requested === "clear"
                    ? "gs"
                    : requested;
            const rx = change.midiParams?.rxChannel;
            // A receive channel outside the part's group is not written, it only warns
            if (
                unit === "rx" &&
                typeof rx === "number" &&
                !canWriteRxLock(part, rx)
            )
                continue;
            const forms = new Array<UnitForm | undefined>();
            if (unit === "patch") {
                const patch = lockedPatch(change);
                if (patch)
                    forms.push(
                        patchForm(
                            part,
                            { ...patch, ...patchSelection(patch, system) },
                            "gs",
                            true
                        )
                    );
                const drumMap = change.midiParams?.drumMap;
                if (drumMap !== undefined && drumMap !== "clear")
                    forms.push(parameterForm(part, "drumMap", drumMap, system));
            } else if (unit === "fineTune" || unit === "keyShift") {
                // The fine tune always fits, a locked key shift must. The difference to the lead is clamped
                const keyShift = change.midiParams?.keyShift;
                if (unit === "fineTune" || typeof keyShift !== "number")
                    continue;
                forms.push(tuningForm(unit, keyShift, system, false));
            } else forms.push(unitForm(change, part, unit, system));
            for (const form of forms) {
                if (!form) continue;
                const { messages, hasChannelForm, sysEx } = form;
                for (const message of messages)
                    MIDIUtils.fromAnalyzedMessage(
                        message(
                            hasChannelForm ? { channel: part % 16 } : { part }
                        ),
                        {
                            preferredSystem: sysEx,
                            port: hasChannelForm ? 0 : part >> 4
                        }
                    );
            }
        }
}
