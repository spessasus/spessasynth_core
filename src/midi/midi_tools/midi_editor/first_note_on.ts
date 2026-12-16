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
import { CHANNEL_MESSAGE_PARAMETERS, MELODIC_MAP } from "../sysex_data";
import type { ClearableParameter, EditContext } from "./types";
import type * as AnalyzedMessage from "../analyzed_message";
import type { MIDISystem } from "../../../soundbank/types";
import { applyProgramChange, resetBankMSB } from "../state_tracker/part_rules";
import { partDrumMap } from "./channel_status";
import { outputSystem } from "./edit_rules";

/**
 * Inserts the locked state of a channel before its first note on (after a reset).
 * The order is the patch, the controllers, the MIDI parameters, the relative fine tune, then the drum setup.
 * The drum map and the bank select it writes are kept in the channel state, as the source tracker does not see them.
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
            !BankSelectHacks.isSystemXG(outputSystem(ctx)) &&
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
                        part: channel,
                        parameter: "drumMap",
                        value: 1
                    },
                    { ticks, preferredSystem: "gs", port: channel >> 4 }
                )
            );
            // Track it, so the file's drum map edits for map 1 get checked against this channel
            channelStatus.outputDrumMap = 1;
        } else if (
            !patch.isGMGSDrum &&
            !BankSelectHacks.isSystemXG(outputSystem(ctx)) &&
            partDrumMap(ctx, channel) !== MELODIC_MAP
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
                        part: channel,
                        parameter: "drumMap",
                        value: MELODIC_MAP
                    },
                    { ticks, preferredSystem: "gs", port: channel >> 4 }
                )
            );
            channelStatus.outputDrumMap = MELODIC_MAP;
        }

        if (BankSelectHacks.isSystemXG(outputSystem(ctx)) && patch.isGMGSDrum) {
            // Best I can do is XG drums
            SpessaLog.info(
                `%cAdding XG Drum change on track %c${ctx.cursor.track}`,
                ConsoleColors.recognized,
                ConsoleColors.value
            );
            desiredBankMSB = BankSelectHacks.getDrumBank(outputSystem(ctx));
            desiredBankLSB = 0;
        }
        // The program change below switches the XG drum setup like the file's own
        channelStatus.outputDrumMap = applyProgramChange(
            {
                bankMSB: desiredBankMSB,
                bankLSB: desiredBankLSB,
                program: desiredProgram,
                isGMGSDrum: patch.isGMGSDrum
            },
            outputSystem(ctx),
            channel,
            partDrumMap(ctx, channel),
            desiredProgram
        );

        // Add bank change (MSB first)
        ctx.cursor.insertBefore(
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
        );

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
            ctx.cursor.insertBefore(ccChange);
            // A locked bank select replaces the file's, the next program change uses it
            if (cc === MIDIControllers.bankSelect)
                channelStatus.outputBankMSB = value;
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
                !canWriteRxLock(outputSystem(ctx), channel, value)
            ) {
                // The file's message stays (handleChannelMIDIParam keeps it)
                SpessaLog.warn(
                    `Can not lock the receive channel of ${channel} to ${value}: the part's port can not address it.`
                );
                continue;
            }
            // A parameter with a channel message is written as one, the rest as a part SysEx.
            // Random pan on has no channel message
            const address =
                CHANNEL_MESSAGE_PARAMETERS.has(param) &&
                !(param === "randomPan" && value)
                    ? { channel }
                    : { part: channel };
            ctx.cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel MIDI Param",
                        ...address,
                        parameter: param,
                        // GS writes the receive channel as a channel on the part's port, XG absolute
                        value:
                            param === "rxChannel" &&
                            value !== -1 &&
                            outputSystem(ctx) !== "xg"
                                ? value % 16
                                : value,
                        ...(param === "rxChannel" && {
                            relative: outputSystem(ctx) !== "xg"
                        })
                    } as AnalyzedMessage.ChannelMIDIParam,
                    {
                        ticks,
                        preferredSystem: outputSystem(ctx),
                        port: channel >> 4
                    }
                )
            );
            // A locked drum map is tracked like the file's
            if (param === "drumMap") {
                channelStatus.outputDrumMap = value;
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
                {
                    ticks,
                    preferredSystem: outputSystem(ctx),
                    port: channel >> 4
                }
            )
        );
    }

    // Add drum setup parameters
    if (!channelChange.drumParams || channelChange.drumParams === "clear")
        return;
    // Match the synthesizer's drum pitch resolution:
    // XG and the SC-55 map (bank LSB 1) use 100 cents, otherwise 50 cents
    const drumPitchStep =
        outputSystem(ctx) === "xg" ||
        (patch !== undefined && patch !== "clear" && patch.bankLSB === 1)
            ? 1
            : 0.5;
    for (const [key, noteParams] of channelChange.drumParams) {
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
            ctx.cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Channel Drum Setup",
                        channel,
                        key,
                        parameter: param,
                        value
                    } as AnalyzedMessage.ChannelDrumSetup,
                    { ticks, drumPitchStep, port: channel >> 4 }
                )
            );
        }
    }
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
 * Follows a program change of the file that the editor keeps, for a part whose drum map the editor follows
 * (see `followsDrumMap` in the channel state). The source tracker follows the other parts by itself.
 * The program change can switch the XG drum setup (see applyProgramChange), with the bank the edited file has.
 * @param ctx The edit context.
 * @param channel The part of the program change, with the port offset.
 * @param program The program number.
 * @param ticks The ticks of the program change. A locked drum map is written again after it.
 * @returns The messages that lock the drum map again, to insert right after the program change.
 */
export function followProgramChange(
    ctx: EditContext,
    channel: number,
    program: number,
    ticks: number
) {
    const channelStatus = ctx.channels[channel];
    if (!channelStatus.followsDrumMap) return [];
    const channelChange = ctx.options.channelChanges.get(channel);
    // The bank the edited file has. The options don't set the patch here, that would delete the program change.
    // Without a locked or cleared bank select, the file's bank selects stay and the controller table has the last one.
    // The tracked patch could also have the bank of a drum map message the editor deleted (the options set the drum map)
    const bankMSB =
        channelChange?.controllers?.get(MIDIControllers.bankSelect) ===
        undefined
            ? ctx.source.parts[channel].controllers[
                  MIDIControllers.bankSelect
              ] >> 7
            : (channelStatus.outputBankMSB ?? resetBankMSB(outputSystem(ctx)));
    const current = partDrumMap(ctx, channel);
    const map = applyProgramChange(
        {
            bankMSB,
            bankLSB: 0,
            program,
            // XG chooses drums by the bank alone, a tracked XG part never has the GS drum flag
            isGMGSDrum: false
        },
        outputSystem(ctx),
        channel,
        current,
        program
    );
    if (map === current) return [];
    // A locked drum map stays locked: it is written again right after the file's program change that switched it
    const locked = channelChange?.midiParams?.drumMap;
    if (locked !== undefined && locked !== "clear") {
        return MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                // A part SysEx from this track, it reaches the part like the file's message
                part: channel,
                parameter: "drumMap",
                value: locked
            },
            {
                ticks,
                preferredSystem: outputSystem(ctx),
                port: ctx.ports.devicePort(ctx.cursor.track)
            }
        );
    }
    channelStatus.outputDrumMap = map;
    return [];
}
