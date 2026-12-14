import type {
    DrumParameter,
    SysExAcceptedArray,
    UserDrumSetParameter
} from "../types";
import type * as AnalyzedMessage from "./analyzed_message";
import type { ChannelMIDIParameter } from "../../synthesizer/audio_engine/channel/parameters/midi";
import type { GSInsertionParameter } from "../../synthesizer/audio_engine/effects/gs/interface/gs_insertion_block";
import {
    type MatrixDestination,
    MatrixDestinations,
    type MIDIController,
    MIDIControllers,
    NonRegisteredParameterTypesLSB,
    NonRegisteredParameterTypesMSB
} from "../enums";

/**
 * If a GS or XG parameter message has its three address bytes and its first data byte, all of them 7-bit.
 * A message cut off before its data can have F7 or nothing there, which would be read as the value.
 * The bytes after the first data byte aren't checked: files write a checksum above 127, two F7 bytes or the next
 * message without F7 in between, and those messages still set their value.
 * Testcase: bladerunner.mid, dont_cry.mid, B'z-survive.mid
 * @param syx The message, without F0.
 * @param address The index of the first address byte.
 */
export function isWholeParameterMessage(
    syx: SysExAcceptedArray,
    address: number
) {
    for (let i = address; i < address + 4; i++)
        if (syx[i] === undefined || syx[i] > 0x7f) return false;
    return true;
}

/**
 * Counts the data bytes of a GS message, which end before the checksum.
 * The checksum is the last byte before the first F7, or before F0 when a file runs into the next message without F7.
 * The length can't be used, as files write two F7 bytes. A checksum above 127 ends the data by itself.
 * @param syx The message, without F0.
 * @param first The index of the first data byte.
 */
export function gsDataByteCount(syx: SysExAcceptedArray, first: number) {
    let end = first;
    while (end < syx.length && syx[end] <= 0x7f) end++;
    return syx[end] === 0xf7 || syx[end] === 0xf0 || end === syx.length
        ? end - first - 1
        : end - first;
}

/**
 * If a GS or XG parameter message has all the data bytes of a parameter that takes more than one.
 * A message cut off after its first data byte would read F7 or the checksum as the next one.
 * GS data is followed by the checksum, which is a 7-bit byte too, so there the checksum position decides.
 * Like the tone number, a GS message needs its checksum and F7 after the data.
 * @param syx The message, without F0.
 * @param first The index of the first data byte.
 * @param count The number of data bytes the parameter takes.
 * @param checksum If the message is a GS message, which has a checksum after its data.
 */
export function hasDataBytes(
    syx: SysExAcceptedArray,
    first: number,
    count: number,
    checksum: boolean
) {
    if (checksum) return gsDataByteCount(syx, first) >= count;
    for (let i = first; i < first + count; i++)
        if (syx[i] === undefined || syx[i] > 0x7f) return false;
    return true;
}

/**
 * The XG controller matrix (08 nn xx): the address of the first of the 6 depths of each source, in the source order
 * (modulation wheel, pitch wheel, channel pressure, polyphonic key pressure, AC1, AC2).
 */
export const XG_MATRIX_SOURCE_ADDRESSES = [
    0x1d, 0x23, 0x4d, 0x53, 0x5a, 0x61
] as const;

/**
 * The destinations of the 6 depths of an XG controller matrix source, in address order.
 */
export const XG_MATRIX_DESTINATIONS: MatrixDestination[] = [
    MatrixDestinations.pitch,
    MatrixDestinations.cutoff,
    MatrixDestinations.amplitude,
    MatrixDestinations.lfo1Pitch,
    MatrixDestinations.lfo1Filter,
    MatrixDestinations.lfo1Amplitude
];

/**
 * Where the parameters of an XG effect block are, in XG EFFECT 1 (`02 01 xx`) or EFFECT 2 (`03 nn xx`).
 * The type takes two data bytes (MSB, LSB). Parameters 1-10 have one form or both:
 * `first` is the address of parameter 1 with one address and one data byte each,
 * `wide` the address of parameter 1 as MSB and LSB, with two addresses and two data bytes each.
 */
export type XGEffectLayout<Named extends string = string> = {
    /**
     * The address of the effect type.
     */
    type: number;
    /**
     * The address of parameter 11. Parameters 11-16 take one address and one data byte each.
     */
    extra: number;
    /**
     * The addresses of the named parameters, one data byte each.
     */
    named: Readonly<Record<Named, number>>;
} & ({ first: number; wide?: undefined } | { first?: number; wide: number });

/**
 * The named parameters of an XG effect block, everything but the type, the numbered ones and the given ones.
 */
type XGNamed<P, Other extends string = never> = Exclude<
    P,
    number | "type" | Other
>;

export const XG_REVERB_LAYOUT = {
    type: 0x00,
    first: 0x02,
    extra: 0x10,
    named: { return: 0x0c, pan: 0x0d }
} as const satisfies XGEffectLayout<
    XGNamed<AnalyzedMessage.XGReverbParam["parameter"]>
>;

export const XG_CHORUS_LAYOUT = {
    type: 0x20,
    first: 0x22,
    extra: 0x30,
    named: { return: 0x2c, pan: 0x2d, sendToReverb: 0x2e }
} as const satisfies XGEffectLayout<
    XGNamed<AnalyzedMessage.XGChorusParam["parameter"]>
>;

/**
 * The connection (5A) is not here, its value is read on its own.
 */
export const XG_VARIATION_LAYOUT = {
    type: 0x40,
    wide: 0x42,
    extra: 0x70,
    named: {
        return: 0x56,
        pan: 0x57,
        sendToReverb: 0x58,
        sendToChorus: 0x59,
        partNumber: 0x5b
    }
} as const satisfies XGEffectLayout<
    XGNamed<AnalyzedMessage.XGVariationParam["parameter"], "connection">
>;

/**
 * Parameters 1-10 have both forms: the LSB alone (`first`) and MSB with LSB (`wide`, Yamaha XG spec v1.32, page 41).
 */
export const XG_INSERTION_LAYOUT = {
    type: 0x00,
    first: 0x02,
    wide: 0x30,
    extra: 0x20,
    named: { partNumber: 0x0c }
} as const satisfies XGEffectLayout<
    XGNamed<AnalyzedMessage.XGInsertionParam["parameter"]>
>;

export const GSUserDrumParamMap: Record<keyof UserDrumSetParameter, number> = {
    pitchCoarse: 1,
    // Should never be used
    pitchFine: 127,
    level: 2,
    assignGroup: 3,
    pan: 4,
    reverbSend: 5,
    chorusSend: 6,
    rxNoteOff: 7,
    rxNoteOn: 8,
    variationSend: 9,
    sourceDrumSet: 0xa,
    program: 0xb,
    sourceNoteNumber: 0xc
};
export const GSDrumParamMap: Record<keyof DrumParameter, number> = {
    pitchCoarse: 1,
    level: 2,
    assignGroup: 3,
    pan: 4,
    reverbSend: 5,
    chorusSend: 6,
    rxNoteOff: 7,
    rxNoteOn: 8,
    variationSend: 9,

    // Not a thing in GS
    pitchFine: 127
};

export const XGDrumParamMap: Record<keyof DrumParameter, number> = {
    pitchCoarse: 0,
    pitchFine: 1,
    level: 2,
    assignGroup: 3,
    pan: 4,
    reverbSend: 5,
    chorusSend: 6,
    variationSend: 7,
    rxNoteOff: 9,
    rxNoteOn: 0xa
};

export const GSReverbAddressMap: Record<
    AnalyzedMessage.GSReverbParam["parameter"],
    number
> = {
    macro: 0x30,
    character: 0x31,
    preLowpass: 0x32,
    level: 0x33,
    time: 0x34,
    delayFeedback: 0x35,
    preDelayTime: 0x37
};
export const GSInsertionAddressMap: Record<keyof GSInsertionParameter, number> =
    {
        sendLevelToReverb: 0x17,
        sendLevelToChorus: 0x18,
        sendLevelToDelay: 0x19,
        controlSource1: 0x1b,
        controlDepth1: 0x1c,
        controlSource2: 0x1d,
        controlDepth2: 0x1e,
        sendEQSwitch: 0x1f
    };
export const GSChorusAddressMap: Record<
    AnalyzedMessage.GSChorusParam["parameter"],
    number
> = {
    macro: 0x38,
    preLowpass: 0x39,
    level: 0x3a,
    feedback: 0x3b,
    delay: 0x3c,
    rate: 0x3d,
    depth: 0x3e,
    sendLevelToReverb: 0x3f,
    sendLevelToDelay: 0x40
};
export const GSDelayAddressMap: Record<
    AnalyzedMessage.GSDelayParam["parameter"],
    number
> = {
    macro: 0x50,
    preLowpass: 0x51,
    timeCenter: 0x52,
    timeRatioLeft: 0x53,
    timeRatioRight: 0x54,
    levelCenter: 0x55,
    levelLeft: 0x56,
    levelRight: 0x57,
    level: 0x58,
    feedback: 0x59,
    sendLevelToReverb: 0x5a
};
export const GSEqualizerAddressMap: Record<
    AnalyzedMessage.GSEqualizerParam["parameter"],
    number
> = {
    lowFrequency: 0x00,
    lowGain: 0x01,
    highFrequency: 0x02,
    highGain: 0x03
};

/**
 * The SysEx addresses of the channel MIDI parameters that GS and XG both set per part.
 * `gs` is the third address byte of GS PATCH PART (`40 1x xx`) and `xg` is the third address byte of
 * XG MULTI PART (`08 nn xx`).
 */
export const PartParamAddressMap = {
    rxChannel: { gs: 0x02, xg: 0x04 },
    assignMode: { gs: 0x14, xg: 0x06 },
    drumMap: { gs: 0x15, xg: 0x07 },
    velocitySenseDepth: { gs: 0x1a, xg: 0x0c },
    velocitySenseOffset: { gs: 0x1b, xg: 0x0d },
    randomPan: { gs: 0x1c, xg: 0x0e },
    cc1: { gs: 0x1f, xg: 0x59 },
    cc2: { gs: 0x20, xg: 0x60 }
} as const satisfies Partial<
    Record<keyof ChannelMIDIParameter, { gs: number; xg: number }>
>;

/**
 * The `Channel MIDI Param` parameters that have a channel message, see {@link AnalyzedMessage.ChannelMessageParameter}.
 */
export const CHANNEL_MESSAGE_PARAMETERS: ReadonlySet<string> =
    new Set<AnalyzedMessage.ChannelMessageParameter>([
        "pressure",
        "pitchWheel",
        "polyMode",
        "randomPan",
        "pitchWheelRange",
        "modulationDepth",
        "keyShift",
        "fineTune"
    ]);

/**
 * The SysEx addresses of the part parameters that are a controller, for the analyzer and the encoder.
 * The analyzer reads some of them with its own rule (see {@link OWN_RULE_PART_CONTROLLERS}).
 * `gs` is the upper nibble of the second address byte (1 patch part, 4 tone map) and the third address byte
 * of the GS part block (`40 bx xx`), `xg` is the third address byte of XG MULTI PART (`08 nn xx`).
 * A controller missing here has no part System Exclusive.
 */
export const PartControllerAddressMap: Partial<
    Record<MIDIController, { gs?: readonly [number, number]; xg?: number }>
> = {
    // GS writes the bank with the program (tone number), a single data byte sets only the bank
    [MIDIControllers.bankSelect]: { gs: [1, 0x00], xg: 0x01 },
    [MIDIControllers.bankSelectLSB]: { gs: [4, 0x00], xg: 0x02 },
    [MIDIControllers.mainVolume]: { gs: [1, 0x19], xg: 0x0b },
    // A value of 0 is random pan in both
    [MIDIControllers.pan]: { gs: [1, 0x1c], xg: 0x0e },
    [MIDIControllers.chorusDepth]: { gs: [1, 0x21], xg: 0x12 },
    [MIDIControllers.reverbDepth]: { gs: [1, 0x22], xg: 0x13 },
    [MIDIControllers.variationDepth]: { gs: [1, 0x2c], xg: 0x14 },
    [MIDIControllers.vibratoRate]: { gs: [1, 0x30], xg: 0x15 },
    [MIDIControllers.vibratoDepth]: { gs: [1, 0x31], xg: 0x16 },
    [MIDIControllers.vibratoDelay]: { gs: [1, 0x37], xg: 0x17 },
    [MIDIControllers.brightness]: { gs: [1, 0x32], xg: 0x18 },
    [MIDIControllers.filterResonance]: { gs: [1, 0x33], xg: 0x19 },
    [MIDIControllers.attackTime]: { gs: [1, 0x34], xg: 0x1a },
    [MIDIControllers.decayTime]: { gs: [1, 0x35], xg: 0x1b },
    [MIDIControllers.releaseTime]: { gs: [1, 0x36], xg: 0x1c },
    // XG writes the switch as 0 or 1
    [MIDIControllers.portamentoOnOff]: { xg: 0x67 },
    [MIDIControllers.portamentoTime]: { xg: 0x68 }
};

/**
 * The NRPN params that map to controllers.
 */
export const NRPNPartParamControllerMap: Partial<
    Record<number, MIDIController>
> = {
    [NonRegisteredParameterTypesLSB.vibratoRate]: MIDIControllers.vibratoRate,
    [NonRegisteredParameterTypesLSB.vibratoDepth]: MIDIControllers.vibratoDepth,
    [NonRegisteredParameterTypesLSB.vibratoDelay]: MIDIControllers.vibratoDelay,
    [NonRegisteredParameterTypesLSB.tvfCutoffFrequency]:
        MIDIControllers.brightness,
    [NonRegisteredParameterTypesLSB.tvfResonance]:
        MIDIControllers.filterResonance,
    [NonRegisteredParameterTypesLSB.envelopeAttackTime]:
        MIDIControllers.attackTime,
    [NonRegisteredParameterTypesLSB.envelopeDecayTime]:
        MIDIControllers.decayTime,
    [NonRegisteredParameterTypesLSB.envelopeReleaseTime]:
        MIDIControllers.releaseTime
};

/**
 * The NRPN MSB of every drum parameter that can be set via NRPN.
 */
export const NRPNDrumParamMap = {
    pitchCoarse: NonRegisteredParameterTypesMSB.drumPitch,
    pitchFine: NonRegisteredParameterTypesMSB.drumPitchFine,
    level: NonRegisteredParameterTypesMSB.drumLevel,
    pan: NonRegisteredParameterTypesMSB.drumPan,
    reverbSend: NonRegisteredParameterTypesMSB.drumReverb,
    chorusSend: NonRegisteredParameterTypesMSB.drumChorus,
    variationSend: NonRegisteredParameterTypesMSB.drumVariation
} as const satisfies Partial<Record<keyof DrumParameter, number>>;

/**
 * The drum parameters that can be set via NRPN.
 */
export type NRPNDrumParameter = keyof typeof NRPNDrumParamMap;

/**
 * {@link NRPNDrumParamMap} reversed: the drum parameter by its NRPN MSB.
 */
export const NRPNDrumParamByMSB = reverseMap(NRPNDrumParamMap);

/**
 * In GS, 0 is melodic and 1 is the first drum map.
 */
export const DEFAULT_GS_DRUM_MAP = 1;
/**
 * In XG, 0 is melodic, 1 is a non-editable drum and 2 is the first drum map.
 */
export const DEFAULT_XG_DRUM_MAP = 2;
/**
 * The drum map number meaning melodic (not a drum channel).
 * Shared by GS and XG.
 */
export const MELODIC_MAP = 0;

/**
 * Turns a table of addresses around: the name by its address.
 * @param table The address of each name.
 */
export function reverseMap<K extends string>(
    table: Readonly<Record<K, number>>
) {
    const map = new Map<number, K>();
    for (const name in table) map.set(table[name], name);
    return map;
}

/**
 * The GS equalizer parameters by their address (`40 02 xx`).
 */
export const GS_EQUALIZER_PARAMETER_BY_ADDRESS = reverseMap(
    GSEqualizerAddressMap
);

/**
 * The named GS insertion parameters by their address (`40 03 xx`).
 */
export const GS_INSERTION_PARAMETER_BY_ADDRESS = reverseMap(
    GSInsertionAddressMap
);

/**
 * The GS reverb, chorus and delay parameters by their address (`40 01 xx`).
 */
export const GS_EFFECT_PARAMETER_BY_ADDRESS = new Map<
    number,
    | {
          type: "GS Reverb Param";
          parameter: AnalyzedMessage.GSReverbParam["parameter"];
      }
    | {
          type: "GS Chorus Param";
          parameter: AnalyzedMessage.GSChorusParam["parameter"];
      }
    | {
          type: "GS Delay Param";
          parameter: AnalyzedMessage.GSDelayParam["parameter"];
      }
>();
for (const [address, parameter] of reverseMap(GSReverbAddressMap))
    GS_EFFECT_PARAMETER_BY_ADDRESS.set(address, {
        type: "GS Reverb Param",
        parameter
    });
for (const [address, parameter] of reverseMap(GSChorusAddressMap))
    GS_EFFECT_PARAMETER_BY_ADDRESS.set(address, {
        type: "GS Chorus Param",
        parameter
    });
for (const [address, parameter] of reverseMap(GSDelayAddressMap))
    GS_EFFECT_PARAMETER_BY_ADDRESS.set(address, {
        type: "GS Delay Param",
        parameter
    });

/**
 * The GS drum parameters by the low nibble of the second address byte (`41 mx kk`).
 */
export const GS_DRUM_PARAMETER_BY_ADDRESS = reverseMap(GSDrumParamMap);

/**
 * The XG drum parameters by the third address byte (`3n kk xx`).
 */
export const XG_DRUM_PARAMETER_BY_ADDRESS = reverseMap(XGDrumParamMap);

/**
 * The part controllers whose address the analyzer reads with its own rule, so the lookup maps below leave them out:
 * the GS tone number (the bank with the program), pan (`0` is random pan) and the XG portamento switch (`0` or `1`).
 */
export const OWN_RULE_PART_CONTROLLERS = {
    gs: [MIDIControllers.bankSelect, MIDIControllers.pan],
    xg: [MIDIControllers.pan, MIDIControllers.portamentoOnOff]
} as const satisfies Record<"gs" | "xg", readonly MIDIController[]>;

/**
 * The part controllers read straight from {@link PartControllerAddressMap}, by the third address byte of
 * XG MULTI PART (`08 nn xx`).
 */
export const XG_PART_CONTROLLER_BY_ADDRESS = new Map<number, MIDIController>();
/**
 * The part controllers read straight from {@link PartControllerAddressMap}, by the block (upper nibble of the second
 * address byte) times 256 plus the third address byte (`40 bx xx`).
 */
export const GS_PART_CONTROLLER_BY_ADDRESS = new Map<number, MIDIController>();
for (const key in PartControllerAddressMap) {
    const controller = Number(key) as MIDIController;
    const address = PartControllerAddressMap[controller];
    if (
        address?.xg !== undefined &&
        !(OWN_RULE_PART_CONTROLLERS.xg as readonly number[]).includes(
            controller
        )
    )
        XG_PART_CONTROLLER_BY_ADDRESS.set(address.xg, controller);
    if (
        address?.gs !== undefined &&
        !(OWN_RULE_PART_CONTROLLERS.gs as readonly number[]).includes(
            controller
        )
    )
        GS_PART_CONTROLLER_BY_ADDRESS.set(
            (address.gs[0] << 8) | address.gs[1],
            controller
        );
}

/**
 * The part parameters written as one plain data byte. The Rx. channel and random pan have their own rules.
 */
export type PlainPartParameter = Exclude<
    keyof typeof PartParamAddressMap,
    "rxChannel" | "randomPan"
>;

const PLAIN_PART_PARAMETERS = Object.keys(PartParamAddressMap).filter(
    (parameter) => parameter !== "rxChannel" && parameter !== "randomPan"
) as PlainPartParameter[];

/**
 * The plain part parameters by the third address byte of XG MULTI PART (`08 nn xx`).
 */
export const XG_PART_PARAMETER_BY_ADDRESS = new Map<number, PlainPartParameter>(
    PLAIN_PART_PARAMETERS.map(
        (parameter) => [PartParamAddressMap[parameter].xg, parameter] as const
    )
);

/**
 * The plain part parameters by the third address byte of GS PATCH PART (`40 1x xx`).
 */
export const GS_PART_PARAMETER_BY_ADDRESS = new Map<number, PlainPartParameter>(
    PLAIN_PART_PARAMETERS.map(
        (parameter) => [PartParamAddressMap[parameter].gs, parameter] as const
    )
);
