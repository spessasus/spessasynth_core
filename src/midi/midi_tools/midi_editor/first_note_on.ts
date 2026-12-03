import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDIMessage } from "../../midi_message";
import { MIDI_DRUM_CHANNEL } from "../../../synthesizer/audio_engine/synth_constants";
import * as MIDIPatchTools from "../../../soundbank/basic_soundbank/midi_patch_tools";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import { MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import type { DrumParameter } from "../../types";
import { DEFAULT_XG_DRUM_MAP, MELODIC_MAP } from "../sysex_data";
import type { ClearableParameter, EditContext } from "./types";
import type * as AnalyzedMessage from "../analyzed_message";
import type { MIDISystem } from "../../../soundbank/types";

/**
 * The device port the part messages written at a channel's first note on are sent from: the port of the note's
 * track, which is the channel's own port.
 * @param channel The channel, with the port offset.
 */
function partPort(channel: number) {
    return channel >> 4;
}

/**
 * Inserts the locked state of a channel before its first note on (after a reset).
 * The order is the patch, the controllers, the MIDI parameters, the relative fine tune, the drum setup,
 * then the locked Rx.NRPN.
 * @param ctx The edit context.
 * @param ticks The tick of the note on.
 * @param channel The channel, with the port offset.
 */
export function firstNoteOn(ctx: EditContext, ticks: number, channel: number) {
    const channelChange = ctx.options.channelChanges.get(channel);
    // Make sure that we want to modify this channel at all
    if (!channelChange) return;
    const channelStatus = ctx.channels[channel];
    const midiChannel = channel % 16;

    // All right, so this is the first note on for this channel
    // The order is:
    // - patch selection
    // - controllers
    // - parameters
    // - relative fine tune
    // - drum setup
    // - locked Rx.NRPN

    // Program change
    const patch = channelChange.patch;
    if (patch && patch !== "clear") {
        SpessaLog.info(
            `%cSetting %c${channel}%c to %c${MIDIPatchTools.toMIDIString(patch)}%c. Track num: %c${ctx.cursor.track}`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );

        let desiredBankMSB = patch.bankMSB;
        let desiredBankLSB = patch.bankLSB;
        const desiredProgram = patch.program;

        // The output event order is: drums -> msb -> lsb -> program change
        if (
            patch.isGMGSDrum &&
            !BankSelectHacks.isSystemXG(ctx.system) &&
            midiChannel !== MIDI_DRUM_CHANNEL
        ) {
            // Add gs drum change first
            SpessaLog.info(
                `%cAdding GS Drum change on track %c${ctx.cursor.track}`,
                ConsoleColors.recognized,
                ConsoleColors.value
            );
            ctx.cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel MIDI Param",
                        channel,
                        parameter: "drumMap",
                        value: 1
                    },
                    { ticks, preferredSystem: "gs", port: partPort(channel) }
                )
            );
            // Track it, so the file's drum map edits for map 1 get checked against this channel
            channelStatus.drumMap = 1;
        } else if (
            !patch.isGMGSDrum &&
            !BankSelectHacks.isSystemXG(ctx.system) &&
            channelStatus.drumMap !== MELODIC_MAP
        ) {
            // A melodic patch on a drum channel, turn the drums off
            SpessaLog.info(
                `%cAdding GS melodic change on track %c${ctx.cursor.track}`,
                ConsoleColors.recognized,
                ConsoleColors.value
            );
            ctx.cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel MIDI Param",
                        channel,
                        parameter: "drumMap",
                        value: MELODIC_MAP
                    },
                    { ticks, preferredSystem: "gs", port: partPort(channel) }
                )
            );
            channelStatus.drumMap = MELODIC_MAP;
        }

        if (BankSelectHacks.isSystemXG(ctx.system) && patch.isGMGSDrum) {
            // Best I can do is XG drums
            SpessaLog.info(
                `%cAdding XG Drum change on track %c${ctx.cursor.track}`,
                ConsoleColors.recognized,
                ConsoleColors.value
            );
            desiredBankMSB = BankSelectHacks.getDrumBank(ctx.system);
            desiredBankLSB = 0;
        }
        // The program change below assigns the XG drum setup like the file's own
        trackXGDrumSetup(
            ctx,
            channel,
            patch.isGMGSDrum || BankSelectHacks.selectsXGDrumKit(desiredBankMSB)
        );

        // Add bank change (MSB first)
        withSwitchOn(ctx, ticks, channel, "rxBankSelect", [
            MIDIMessage.controllerChange(
                ticks,
                midiChannel,
                MIDIControllers.bankSelect,
                desiredBankMSB
            ),
            MIDIMessage.controllerChange(
                ticks,
                midiChannel,
                MIDIControllers.bankSelectLSB,
                desiredBankLSB
            )
        ]);

        // Add program change
        ctx.cursor.insertBefore(
            MIDIMessage.programChange(ticks, midiChannel, desiredProgram)
        );
    }

    // Add absolute tuning to the inserted tune.
    const absoluteTune = channelChange.midiParams?.fineTune;
    let finalTune: number | undefined;

    if (absoluteTune !== undefined && absoluteTune !== "clear") {
        // The parameter "fineTune" has been explicitly set, this is the absolute
        // Add the relative tuning to the absolute MIDI param
        const newTune = channelStatus.relativeFineTune + absoluteTune;
        channelStatus.currentKeyShift = Math.trunc(newTune / 100);
        finalTune = newTune % 100;
    } else if (channelStatus.relativeFineTune !== 0) {
        // Make the relative tuning be set in MIDI parameters.
        // Fine tune in channel MIDI Params is absolute, add the relative one to it.
        // A cleared param still applies the relative tune, if any.
        const newTune =
            channelStatus.relativeFineTune + channelStatus.currentFineTune;
        channelStatus.currentKeyShift = Math.trunc(newTune / 100);
        finalTune = newTune % 100;
    }

    // Add controllers
    if (channelChange.controllers)
        for (const [cc, value] of channelChange.controllers) {
            if (value === "clear") continue;
            const ccChange = MIDIMessage.controllerChange(
                ticks,
                midiChannel,
                cc,
                value
            );
            if (
                cc === MIDIControllers.bankSelect ||
                cc === MIDIControllers.bankSelectLSB
            )
                withSwitchOn(ctx, ticks, channel, "rxBankSelect", [ccChange]);
            else ctx.cursor.insertBefore(ccChange);
            // A locked bank select replaces the file's, the next program change uses it
            if (cc === MIDIControllers.bankSelect)
                channelStatus.bankMSB = value;
        }

    // Add MIDI parameters
    if (channelChange.midiParams) {
        for (const [param, value] of Object.entries(
            channelChange.midiParams
        ) as {
            [P in keyof ChannelMIDIParameter]: [
                P,
                ClearableParameter<ChannelMIDIParameter[P]>
            ];
        }[keyof ChannelMIDIParameter][]) {
            // Fine tune is inserted below from the calculated value above,
            // Don't set it here
            if (
                value === "clear" ||
                param === "fineTune" ||
                // The locked Rx.NRPN goes after the drum parameters, so they still apply
                param === "rxNRPN" ||
                // Random pan may not be added if pan is explicitly set
                (param === "randomPan" &&
                    !value &&
                    // Clearing the pan does not stop the random pan, so specific number.
                    typeof channelChange?.controllers?.get(
                        MIDIControllers.pan
                    ) === "number")
            )
                continue;
            if (
                param === "rxChannel" &&
                !canWriteRxLock(ctx.system, channel, value)
            ) {
                // The file's message stays (handleChannelMIDIParam keeps it)
                SpessaLog.warn(
                    `Can not lock the receive channel of ${channel} to ${value}: the part's port can not address it.`
                );
                continue;
            }
            ctx.cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel MIDI Param",
                        channel,
                        parameter: param,
                        // GS writes the receive channel as a channel on the part's port, XG absolute
                        value:
                            param === "rxChannel" &&
                            value !== -1 &&
                            ctx.system !== "xg"
                                ? value % 16
                                : value
                    } as AnalyzedMessage.ChannelMIDIParam,
                    {
                        ticks,
                        preferredSystem: ctx.system,
                        port: partPort(channel)
                    }
                )
            );
            // A locked drum map and receive switch are tracked like the file's
            if (param === "drumMap") {
                channelStatus.drumMap = value;
            } else if (param === "rxBankSelect") {
                channelStatus.rxBankSelect = value;
            }
        }
    }

    // Insert the target fine tune
    if (finalTune !== undefined) {
        ctx.cursor.insertBefore(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    channel,
                    parameter: "fineTune",
                    value: finalTune
                },
                { ticks, preferredSystem: ctx.system, port: partPort(channel) }
            )
        );
    }

    // Add drum setup parameters
    const drumParams = channelChange.drumParams;
    if (drumParams && drumParams !== "clear") {
        // Match the synthesizer's drum pitch resolution:
        // XG and the SC-55 map (bank LSB 1) use 100 cents, otherwise 50 cents
        const drumPitchStep =
            ctx.system === "xg" ||
            (patch !== undefined && patch !== "clear" && patch.bankLSB === 1)
                ? 1
                : 0.5;
        const drumMessages = new Array<MIDIMessage>();
        for (const [key, noteParams] of drumParams) {
            // Note cleared
            if (noteParams === "clear") continue;
            for (const [param, value] of Object.entries(noteParams) as {
                [P in keyof DrumParameter]: [
                    P,
                    ClearableParameter<DrumParameter[P]>
                ];
            }[keyof DrumParameter][]) {
                // Parameter cleared
                if (value === "clear" || value === undefined) continue;
                drumMessages.push(
                    ...MIDIUtils.fromAnalyzedMessage(
                        {
                            type: "Channel Drum Setup",
                            channel,
                            key,
                            parameter: param,
                            value
                        } as AnalyzedMessage.ChannelDrumSetup,
                        { ticks, drumPitchStep, port: partPort(channel) }
                    )
                );
            }
        }
        if (drumMessages.length > 0)
            withSwitchOn(ctx, ticks, channel, "rxNRPN", drumMessages);
    }

    // The locked Rx.NRPN, after the drum parameters
    const lockedNRPN = channelChange.midiParams?.rxNRPN;
    if (lockedNRPN !== undefined && lockedNRPN !== "clear")
        writeReceiveSwitch(ctx, ticks, channel, "rxNRPN", lockedNRPN);
}

/**
 * Inserts the editor's own messages that a receive switch decides (bank selects or NRPN). When the part has the
 * switch off in the written file (the file turned it off), it goes on right before them and off again right after,
 * so the file's later messages the part ignored stay ignored.
 * A switch the options lock is written after the editor's writes, so it decides the final state instead.
 * @param ctx The edit context.
 * @param ticks The tick time.
 * @param channel The part's channel.
 * @param parameter The switch.
 * @param messages The editor's messages.
 */
function withSwitchOn(
    ctx: EditContext,
    ticks: number,
    channel: number,
    parameter: "rxBankSelect" | "rxNRPN",
    messages: MIDIMessage[]
) {
    const wasOff = !ctx.channels[channel][parameter];
    if (wasOff) writeReceiveSwitch(ctx, ticks, channel, parameter, true);
    ctx.cursor.insertBefore(...messages);
    const locked =
        ctx.options.channelChanges.get(channel)?.midiParams?.[parameter];
    if (wasOff && (locked === undefined || locked === "clear"))
        writeReceiveSwitch(ctx, ticks, channel, parameter, false);
}

/**
 * Writes a receive switch of a part as a part SysEx from its own port, like the editor's other part writes,
 * and tracks it.
 * @param ctx The edit context.
 * @param ticks The tick time.
 * @param channel The part's channel.
 * @param parameter The switch.
 * @param value If the switch is on.
 */
function writeReceiveSwitch(
    ctx: EditContext,
    ticks: number,
    channel: number,
    parameter: "rxBankSelect" | "rxNRPN",
    value: boolean
) {
    ctx.cursor.insertBefore(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel,
                parameter,
                value
            },
            {
                ticks,
                preferredSystem: ctx.system,
                port: partPort(channel)
            }
        )
    );
    ctx.channels[channel][parameter] = value;
}

/**
 * Decides if a locked receive channel can be written for a part from its own port.
 * XG counts it from the part's group of 4 ports, GS writes a channel on the part's port.
 * Writing it modulo would move the lock to another group or port (part 70 locked to 5 would read back as 69).
 * @param system The MIDI system the editor writes for.
 * @param channel The part's channel.
 * @param value The locked receive channel, -1 for OFF.
 */
export function canWriteRxLock(
    system: MIDISystem,
    channel: number,
    value: number
) {
    if (value === -1) return true;
    return system === "xg"
        ? value >> 6 === channel >> 6
        : value >> 4 === channel >> 4;
}

/**
 * Tracks the XG drum setup a program change assigns, like the synth.
 * A part in normal mode switched to a drum kit uses Drum Setup 2, and a melodic voice brings it back to normal.
 * Part 10 keeps Drum Setup 1. A part set to the plain drum mode (no setup) is left alone.
 * @param ctx The edit context.
 * @param channel The channel of the program change.
 * @param isDrum If the program change selects a drum kit.
 * @param programChange The ticks of the file's program change. A locked drum map is written again after it.
 * @returns The messages that lock the drum map again, to insert right after the program change.
 */
export function trackXGDrumSetup(
    ctx: EditContext,
    channel: number,
    isDrum: boolean,
    programChange?: { ticks: number }
) {
    if (ctx.system !== "xg" || channel % 16 === MIDI_DRUM_CHANNEL) return [];
    const channelStatus = ctx.channels[channel];
    const drumSetup2 = DEFAULT_XG_DRUM_MAP + 1;
    let map = channelStatus.drumMap;
    if (isDrum && map === MELODIC_MAP) map = drumSetup2;
    else if (!isDrum && map === drumSetup2) map = MELODIC_MAP;
    if (map === channelStatus.drumMap) return [];
    // A locked drum map stays locked: it is written again right after the file's program change that switched it
    const locked = ctx.options.channelChanges.get(channel)?.midiParams?.drumMap;
    if (programChange && locked !== undefined && locked !== "clear") {
        return MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                // A part SysEx from this track, it reaches the part like the file's message
                channel,
                parameter: "drumMap",
                value: locked
            },
            {
                ticks: programChange.ticks,
                preferredSystem: ctx.system,
                port: ctx.ports.devicePort(ctx.cursor.track)
            }
        );
    }
    channelStatus.drumMap = map;
    return [];
}
