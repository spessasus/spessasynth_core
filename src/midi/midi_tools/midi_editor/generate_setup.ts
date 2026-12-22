import type { MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import { SpessaLog } from "../../../utils/loggin";
import { portEvent } from "../port_tracker";
import type { MIDISystem } from "../../../soundbank/types";
import type { GlobalMIDIParameter } from "../../../synthesizer/audio_engine/parameters/midi";
import * as MIDIUtils from "../midi_utils";
import type { UserDrumSetParameter } from "../../types";
import type * as AnalyzedMessage from "../analyzed_message";
import { GSEqualizerAddressMap, GSInsertionAddressMap } from "../sysex_data";
import type {
    ClearableParameter,
    EditContext,
    ModifyMIDIOptions
} from "./types";
import type {
    GSChorusParameter,
    GSDelayParameter,
    GSReverbParameter
} from "../../../synthesizer/audio_engine/effects/gs/types";

/**
 * The GS reverb parameters in the order the setup writes them.
 * A record, so adding or removing a parameter in {@link GSReverbParameter} fails the build until it is listed here.
 */
const GS_REVERB_SETUP = {
    level: true,
    preLowpass: true,
    character: true,
    time: true,
    delayFeedback: true,
    preDelayTime: true
} satisfies Record<keyof GSReverbParameter, true>;

/**
 * The GS chorus parameters in the order the setup writes them.
 * A record, so adding or removing a parameter in {@link GSChorusParameter} fails the build until it is listed here.
 */
const GS_CHORUS_SETUP = {
    level: true,
    preLowpass: true,
    feedback: true,
    delay: true,
    rate: true,
    depth: true,
    sendLevelToReverb: true,
    sendLevelToDelay: true
} satisfies Record<keyof GSChorusParameter, true>;

/**
 * The GS delay parameters in the order the setup writes them.
 * A record, so adding or removing a parameter in {@link GSDelayParameter} fails the build until it is listed here.
 */
const GS_DELAY_SETUP = {
    level: true,
    preLowpass: true,
    timeCenter: true,
    timeRatioLeft: true,
    timeRatioRight: true,
    levelCenter: true,
    levelLeft: true,
    levelRight: true,
    feedback: true,
    sendLevelToReverb: true
} satisfies Record<keyof GSDelayParameter, true>;

/**
 * Where a setup goes: the file, the port the track is on there, and if a port event may be written on the track
 * (not on a track with notes and no port event).
 */
interface SetupPlacement {
    readonly midi: Pick<BasicMIDI, "getPortOffset" | "portChannelOffsetMap">;
    readonly trackPort: number;
    readonly canWrap: boolean;
}

/**
 * Checks if every value of the global options fits its message, so a wrong one throws before the file is changed.
 * The systems all take the same values, and each one has its own effects.
 * @param options The global options.
 * @throws Error for a value that doesn't fit.
 */
export function checkSetupValues(options: Omit<ModifyMIDIOptions, "channels">) {
    for (const system of ["gs", "xg"] as const)
        generateSetup(
            {
                ...options,
                // The part channels only decide the port, that needs the file
                xgVariationPartChannel: undefined,
                xgInsertionPartChannels: undefined
            },
            0,
            system,
            {
                midi: { getPortOffset: () => 0, portChannelOffsetMap: [0] },
                trackPort: 0,
                canWrap: false
            }
        );
}

/**
 * Where a setup goes, see {@link generateSetup}.
 * @param ctx The edit context.
 * @param track The track number.
 * @param trackPort The port the track is on where the setup goes.
 */
export function setupPlacement(
    ctx: EditContext,
    track: number,
    trackPort: number
): SetupPlacement {
    // A first port event on a track with notes would change the port routing of the whole file
    const canWrap = !ctx.scan.fixedPortTracks.has(track);
    return { midi: ctx.midi, trackPort, canWrap };
}

/**
 * Generates a full setup after a reset is encountered.
 * @param options The global options (MIDI parameters, effects, User Drum Sets).
 * @param targetTicks The tick of the reset the setup goes after.
 * @param system The system the setup is written for.
 * @param placement Where the setup goes.
 * @returns The setup messages.
 */
export function generateSetup(
    options: Omit<ModifyMIDIOptions, "channels">,
    targetTicks: number,
    system: MIDISystem,
    placement: SetupPlacement
) {
    /*
    ---
    MIDI RESET
    Here is the code that inserts all parameters after a reset
    ---
     */
    const output = new Array<MIDIMessage>();
    // Note: the encoder throws for values that do not fit their message.
    // Snapshot values come from the synth's effect processors, which clamp every parameter, so they always fit,
    // And a hand-made out of range value is an error on purpose.
    // The effects and User Drum Sets are always written as GS or XG,
    // Only the global MIDI parameters follow the system (Universal for GM)
    const add = (
        message: AnalyzedMessage.Encodable,
        messageSystem: MIDISystem = "gs"
    ) => {
        output.push(
            ...MIDIUtils.fromAnalyzedMessage(message, {
                ticks: targetTicks,
                preferredSystem: messageSystem
            })
        );
    };

    // An XG effect part number counts from the group of 4 ports it is sent on.
    // A part of another group than the track's is written on a port of that group, then the track's port again
    const addPart = (
        message:
            AnalyzedMessage.XGInsertionParam | AnalyzedMessage.XGVariationParam,
        channel?: number
    ) => {
        const { midi, trackPort, canWrap } = placement;
        // A part number that reached no part when it was sent (from port -1) is written as no part
        if (
            channel === -1 &&
            typeof message.value === "number" &&
            message.value <= 0x3f
        ) {
            add({ ...message, value: 0x7f }, "xg");
            return;
        }
        const group = channel === undefined || channel < 0 ? -1 : channel >> 6;
        if (
            group === -1 ||
            group === (midi.getPortOffset(trackPort) ?? 0) >> 6
        ) {
            add(message, "xg");
            return;
        }
        // Any port of the file in that group gives the same XG part numbers.
        // On a track with notes and no port event the part can't be written (a port event would change the
        // File's port routing), the effect then has no part like after the file's own message was removed
        const port = midi.portChannelOffsetMap.findIndex(
            (_, p) => (midi.getPortOffset(p) ?? -64) >> 6 === group
        );
        if (port === -1 || !canWrap) {
            SpessaLog.warn(
                `Dropping the XG effect part ${channel}: the setup's track can not reach its port.`
            );
            return;
        }
        output.push(portEvent(targetTicks, port));
        add(message, "xg");
        output.push(portEvent(targetTicks, trackPort));
    };

    // Add MIDI parameters
    const midiParamKeys = Object.keys(
        options.midiParams ?? {}
    ) as (keyof GlobalMIDIParameter)[];
    for (const param of midiParamKeys) {
        if (param === "system") continue;
        const value = options.midiParams?.[param];
        if (value === undefined || value === "clear") continue;
        add(
            {
                type: "Global MIDI Param",
                parameter: param,
                value
            },
            system
        );
    }

    // Add effects
    if (system === "xg") {
        if (options.xgReverbParams && options.xgReverbParams !== "clear") {
            const p = options.xgReverbParams;
            add({ type: "XG Reverb Param", parameter: "type", value: p.type });
            add({
                type: "XG Reverb Param",
                parameter: "return",
                value: p.return
            });
            add({ type: "XG Reverb Param", parameter: "pan", value: p.pan });
            for (let param = 0; param < p.params.length; param++) {
                add({
                    type: "XG Reverb Param",
                    parameter: param,
                    value: p.params[param]
                });
            }
        }
        if (options.xgChorusParams && options.xgChorusParams !== "clear") {
            const p = options.xgChorusParams;
            add({ type: "XG Chorus Param", parameter: "type", value: p.type });
            add({
                type: "XG Chorus Param",
                parameter: "return",
                value: p.return
            });
            add({ type: "XG Chorus Param", parameter: "pan", value: p.pan });
            add({
                type: "XG Chorus Param",
                parameter: "sendToReverb",
                value: p.sendToReverb
            });
            for (let param = 0; param < p.params.length; param++) {
                add({
                    type: "XG Chorus Param",
                    parameter: param,
                    value: p.params[param]
                });
            }
        }
        if (
            options.xgVariationParams &&
            options.xgVariationParams !== "clear"
        ) {
            const p = options.xgVariationParams;
            add({
                type: "XG Variation Param",
                parameter: "type",
                value: p.type
            });
            add({
                type: "XG Variation Param",
                parameter: "return",
                value: p.return
            });
            add({ type: "XG Variation Param", parameter: "pan", value: p.pan });
            add({
                type: "XG Variation Param",
                parameter: "sendToReverb",
                value: p.sendToReverb
            });
            add({
                type: "XG Variation Param",
                parameter: "sendToChorus",
                value: p.sendToChorus
            });
            add({
                type: "XG Variation Param",
                parameter: "connection",
                value: p.insertionMode ? "insertion" : "system"
            });
            addPart(
                {
                    type: "XG Variation Param",
                    parameter: "partNumber",
                    value: p.partNumber
                },
                options.xgVariationPartChannel
            );
            for (let param = 0; param < p.params.length; param++) {
                add({
                    type: "XG Variation Param",
                    parameter: param,
                    value: p.params[param]
                });
            }
        }
        if (options.xgInsertionParams) {
            for (const [
                insertionNumber,
                snapshot
            ] of options.xgInsertionParams) {
                if (snapshot === "clear") {
                    continue;
                }
                add({
                    type: "XG Insertion Param",
                    insertionNumber,
                    parameter: "type",
                    value: snapshot.type
                });
                addPart(
                    {
                        type: "XG Insertion Param",
                        insertionNumber,
                        parameter: "partNumber",
                        value: snapshot.partNumber
                    },
                    options.xgInsertionPartChannels?.[insertionNumber]
                );
                for (let param = 0; param < snapshot.params.length; param++) {
                    add({
                        type: "XG Insertion Param",
                        insertionNumber,
                        parameter: param,
                        value: snapshot.params[param]
                    });
                }
            }
        }
    } else {
        if (options.gsReverbParams && options.gsReverbParams !== "clear") {
            const p = options.gsReverbParams;
            for (const parameter of Object.keys(
                GS_REVERB_SETUP
            ) as (keyof GSReverbParameter)[]) {
                add({
                    type: "GS Reverb Param",
                    parameter,
                    value: p[parameter]
                });
            }
        }
        if (options.gsChorusParams && options.gsChorusParams !== "clear") {
            const p = options.gsChorusParams;
            for (const parameter of Object.keys(
                GS_CHORUS_SETUP
            ) as (keyof GSChorusParameter)[]) {
                add({
                    type: "GS Chorus Param",
                    parameter,
                    value: p[parameter]
                });
            }
        }
        if (options.gsDelayParams && options.gsDelayParams !== "clear") {
            const p = options.gsDelayParams;
            for (const parameter of Object.keys(
                GS_DELAY_SETUP
            ) as (keyof GSDelayParameter)[]) {
                add({
                    type: "GS Delay Param",
                    parameter,
                    value: p[parameter]
                });
            }
        }
        if (
            options.gsEqualizerParams &&
            options.gsEqualizerParams !== "clear"
        ) {
            const p = options.gsEqualizerParams;
            for (const parameter of Object.keys(
                GSEqualizerAddressMap
            ) as (keyof typeof GSEqualizerAddressMap)[]) {
                add({
                    type: "GS Equalizer Param",
                    parameter,
                    value: p[parameter]
                });
            }
        }
        if (
            options.gsInsertionParams &&
            options.gsInsertionParams !== "clear"
        ) {
            const p = options.gsInsertionParams;
            // This adds them in order
            // The order is:
            // Type (resets the params and sends)
            // Changed params (255 is the type default)
            // Sends and EFX control
            add({
                type: "GS Insertion Param",
                parameter: "type",
                value: p.type
            });
            for (let param = 0; param < p.params.length; param++) {
                const value = p.params[param];
                if (value === 255) continue;
                add({ type: "GS Insertion Param", parameter: param, value });
            }
            for (const parameter of Object.keys(
                GSInsertionAddressMap
            ) as (keyof typeof GSInsertionAddressMap)[]) {
                add({
                    type: "GS Insertion Param",
                    parameter,
                    value: p[parameter]
                } as AnalyzedMessage.GSInsertionParam);
            }
        }
    }

    // User Drum parameters
    if (options.userDrumParams)
        for (const [drumSet, params] of options.userDrumParams) {
            if (params !== "clear") {
                for (const [midiNote, noteParams] of params) {
                    // Note cleared
                    if (noteParams === "clear") continue;

                    for (const [parameter, value] of Object.entries(
                        noteParams
                    ) as {
                        [K in keyof UserDrumSetParameter]: [
                            K,
                            ClearableParameter<UserDrumSetParameter[K]>
                        ];
                    }[keyof UserDrumSetParameter][]) {
                        // Parameter cleared, or not a thing in GS
                        if (
                            value === "clear" ||
                            value === undefined ||
                            parameter === "pitchFine"
                        )
                            continue;
                        add({
                            type: "User Drum Setup",
                            drumSet,
                            midiNote,
                            parameter,
                            value
                        } as AnalyzedMessage.UserDrumSetup);
                    }
                }
            }
        }

    return output;
}
