import type { DrumParameter, UserDrumSetParameter } from "../types";
import type { SysExAcceptedArray } from "../../utils/types";
import type * as AnalyzedMessage from "./analyzed_message";
import type { ChannelMIDIParameter } from "../parameters/channel";
import type { GSInsertionParameter } from "../parameters/gs_effects";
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
 * Calculates the checksum of a Roland message (SC-8850 manual, page 245).
 * @param bytes The bytes that hold the address and the data.
 * @param first The index of the first address byte.
 * @param end The index after the last data byte.
 */
export function rolandChecksum(
    bytes: SysExAcceptedArray,
    first = 0,
    end = bytes.length
) {
    let sum = 0;
    for (let i = first; i < end; i++) sum += bytes[i];
    return (128 - (sum % 128)) & 0x7f;
}

/**
 * Finds where the data of a System Exclusive ends: at the first byte above 7F (normally F7),
 * or at the end of a message that was cut off.
 * @param syx The message, without F0.
 * @param first The index to start from.
 */
export function sysExDataEnd(syx: SysExAcceptedArray, first: number) {
    let end = first;
    while (end < syx.length && syx[end] <= 0x7f) end++;
    return end;
}

/**
 * Counts the data bytes of a GS message, which end before the checksum.
 * The checksum is the last byte before the first F7, or before F0 when a file runs into the next message without F7.
 * The length can't be used, as files write two F7 bytes. A checksum above 127 ends the data by itself.
 * @param syx The message, without F0.
 * @param first The index of the first data byte.
 */
export function gsDataByteCount(syx: SysExAcceptedArray, first: number) {
    const end = sysExDataEnd(syx, first);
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

/**
 * The addresses of the GS User Drum Set parameters. GS has no fine pitch.
 */
export const GSUserDrumParamMap = {
    pitchCoarse: 1,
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
} as const satisfies Partial<Record<keyof UserDrumSetParameter, number>>;
/**
 * The addresses of the GS drum map parameters. GS has no fine pitch.
 */
export const GSDrumParamMap = {
    pitchCoarse: 1,
    level: 2,
    assignGroup: 3,
    pan: 4,
    reverbSend: 5,
    chorusSend: 6,
    rxNoteOff: 7,
    rxNoteOn: 8,
    variationSend: 9
} as const satisfies Partial<Record<keyof DrumParameter, number>>;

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
 * The SysEx addresses of the channel MIDI parameters that are set per part with one data byte.
 * `gs` is the upper nibble of the second address byte (1 patch part, 4 tone map) and the third address byte
 * of the GS part block (`40 bx xx`), `xg` is the third address byte of XG MULTI PART (`08 nn xx`).
 * A parameter without `xg` is GS only.
 */
export const PartParamAddressMap = {
    rxChannel: { gs: [1, 0x02], xg: 0x04 },
    assignMode: { gs: [1, 0x14], xg: 0x06 },
    drumMap: { gs: [1, 0x15], xg: 0x07 },
    velocitySenseDepth: { gs: [1, 0x1a], xg: 0x0c },
    velocitySenseOffset: { gs: [1, 0x1b], xg: 0x0d },
    randomPan: { gs: [1, 0x1c], xg: 0x0e },
    cc1: { gs: [1, 0x1f], xg: 0x59 },
    cc2: { gs: [1, 0x20], xg: 0x60 },
    toneMap0: { gs: [4, 0x01] }
} as const satisfies Partial<
    Record<
        keyof ChannelMIDIParameter,
        { gs: readonly [number, number]; xg?: number }
    >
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

// The GS pitch offset fine byte: 0x80 is 0 Hz, 0x08 is -12 Hz and 0xF8 is +12 Hz
export const PITCH_OFFSET_FINE_ZERO_BYTE = 0x80;
export const PITCH_OFFSET_FINE_MIN_BYTE = 0x08;
export const PITCH_OFFSET_FINE_MAX_BYTE = 0xf8;

/**
 * The GS chorus parameters by their GM2 Global Parameter Control number.
 */
export const GM2_CHORUS_PARAMETERS: readonly (
    AnalyzedMessage.GSChorusParam["parameter"] | undefined
)[] = ["macro", "rate", "depth", "feedback", "sendLevelToReverb"];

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
 * The GS user drum set parameters by the low nibble of the second address byte (`21 dx kk`).
 */
export const GS_USER_DRUM_PARAMETER_BY_ADDRESS = reverseMap(GSUserDrumParamMap);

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
export const XG_PART_PARAMETER_BY_ADDRESS = new Map<
    number,
    PlainPartParameter
>();
/**
 * The plain part parameters by the GS address, `(upper nibble of the second byte << 8) | third byte`
 * (see {@link PartParamAddressMap}).
 */
export const GS_PART_PARAMETER_BY_ADDRESS = new Map<
    number,
    PlainPartParameter
>();
for (const parameter of PLAIN_PART_PARAMETERS) {
    const address: { gs: readonly [number, number]; xg?: number } =
        PartParamAddressMap[parameter];
    if (address.xg !== undefined)
        XG_PART_PARAMETER_BY_ADDRESS.set(address.xg, parameter);
    GS_PART_PARAMETER_BY_ADDRESS.set(
        (address.gs[0] << 8) | address.gs[1],
        parameter
    );
}

/**
 * Where a parameter that the synthesizer has no sound for sits, see {@link AnalyzedMessage.UnsupportedParam}.
 * The bytes the kind fills in are 0 in the address:
 * - `global`: none, the address is the whole address.
 * - `part`: the part number goes in the second byte.
 * - `drum`: the drum setup number goes in the low nibble of the first byte and the key in the second.
 * - `insertion`: the insertion effect number goes in the second byte.
 * - `adPart`: the A/D part number goes in the second byte.
 * - `pluginBoard`: the board type goes in the second byte and the serial number in the third.
 * - `gsPart`: GS only, the GS part number goes in the low nibble of the second byte, the high nibble stays as given.
 *   The first byte is block A (`40`) here, block B (`50`) reaches the parts of the other port of the pair.
 * - `gsPort`: GS only, it reaches the 16 parts of one device port. Block A (`40`) is the sender's port, block B (`50`)
 *   the other port of its pair, the second and third byte are the address.
 */
export interface UnsupportedParameterAddress {
    /**
     * Which address bytes the message fills in.
     */
    kind:
        | "global"
        | "part"
        | "drum"
        | "insertion"
        | "adPart"
        | "pluginBoard"
        | "gsPart"
        | "gsPort";
    /**
     * The address, with 0 in the bytes the kind fills in.
     */
    address: readonly [number, number, number];
    /**
     * The number of data bytes.
     */
    size: number;
}

const unsupported = <K extends UnsupportedParameterAddress["kind"]>(
    kind: K,
    a1: number,
    a2: number,
    a3: number,
    size = 1
): UnsupportedParameterAddress & { kind: K } => ({
    kind,
    address: [a1, a2, a3],
    size
});

/**
 * The XG parameters the synthesizer has no sound for, by their spec name (Yamaha XG spec v1.32, tables 3-3 to 3-9,
 * and the PLUGIN BOARD table of the MU128 and MU2000 manuals). A name the spec uses in more than one block starts
 * with the block. The analyzer decodes them so a file keeps them, the synthesizer passes them by.
 * Bytes the spec marks as not used without a name aren't here.
 */
export const XG_UNSUPPORTED_PARAMETERS = {
    // EFFECT 1, variation (02 01 xx)
    mwVariationControlDepth: unsupported("global", 0x02, 0x01, 0x5c),
    bendVariationControlDepth: unsupported("global", 0x02, 0x01, 0x5d),
    catVariationControlDepth: unsupported("global", 0x02, 0x01, 0x5e),
    ac1VariationControlDepth: unsupported("global", 0x02, 0x01, 0x5f),
    ac2VariationControlDepth: unsupported("global", 0x02, 0x01, 0x60),

    // MULTI EQ (02 40 xx)
    multiEQType: unsupported("global", 0x02, 0x40, 0x00),
    multiEQGain1: unsupported("global", 0x02, 0x40, 0x01),
    multiEQFrequency1: unsupported("global", 0x02, 0x40, 0x02),
    multiEQQ1: unsupported("global", 0x02, 0x40, 0x03),
    multiEQShape1: unsupported("global", 0x02, 0x40, 0x04),
    multiEQGain2: unsupported("global", 0x02, 0x40, 0x05),
    multiEQFrequency2: unsupported("global", 0x02, 0x40, 0x06),
    multiEQQ2: unsupported("global", 0x02, 0x40, 0x07),
    multiEQGain3: unsupported("global", 0x02, 0x40, 0x09),
    multiEQFrequency3: unsupported("global", 0x02, 0x40, 0x0a),
    multiEQQ3: unsupported("global", 0x02, 0x40, 0x0b),
    multiEQGain4: unsupported("global", 0x02, 0x40, 0x0d),
    multiEQFrequency4: unsupported("global", 0x02, 0x40, 0x0e),
    multiEQQ4: unsupported("global", 0x02, 0x40, 0x0f),
    multiEQGain5: unsupported("global", 0x02, 0x40, 0x11),
    multiEQFrequency5: unsupported("global", 0x02, 0x40, 0x12),
    multiEQQ5: unsupported("global", 0x02, 0x40, 0x13),
    multiEQShape5: unsupported("global", 0x02, 0x40, 0x14),

    // EFFECT 2, insertion n (03 nn xx)
    mwInsertionControlDepth: unsupported("insertion", 0x03, 0, 0x0d),
    bendInsertionControlDepth: unsupported("insertion", 0x03, 0, 0x0e),
    catInsertionControlDepth: unsupported("insertion", 0x03, 0, 0x0f),
    ac1InsertionControlDepth: unsupported("insertion", 0x03, 0, 0x10),
    ac2InsertionControlDepth: unsupported("insertion", 0x03, 0, 0x11),

    // MULTI PART (08 nn xx)
    elementReserve: unsupported("part", 0x08, 0, 0x00),
    // Two nibbles
    detune: unsupported("part", 0x08, 0, 0x09, 2),
    noteLimitLow: unsupported("part", 0x08, 0, 0x0f),
    noteLimitHigh: unsupported("part", 0x08, 0, 0x10),
    rcvPitchBend: unsupported("part", 0x08, 0, 0x30),
    rcvChannelAfterTouch: unsupported("part", 0x08, 0, 0x31),
    rcvProgramChange: unsupported("part", 0x08, 0, 0x32),
    rcvControlChange: unsupported("part", 0x08, 0, 0x33),
    rcvPolyAfterTouch: unsupported("part", 0x08, 0, 0x34),
    rcvNoteMessage: unsupported("part", 0x08, 0, 0x35),
    rcvRPN: unsupported("part", 0x08, 0, 0x36),
    rcvNRPN: unsupported("part", 0x08, 0, 0x37),
    rcvModulation: unsupported("part", 0x08, 0, 0x38),
    rcvVolume: unsupported("part", 0x08, 0, 0x39),
    rcvPan: unsupported("part", 0x08, 0, 0x3a),
    rcvExpression: unsupported("part", 0x08, 0, 0x3b),
    rcvHold1: unsupported("part", 0x08, 0, 0x3c),
    rcvPortamento: unsupported("part", 0x08, 0, 0x3d),
    rcvSostenuto: unsupported("part", 0x08, 0, 0x3e),
    rcvSoftPedal: unsupported("part", 0x08, 0, 0x3f),
    rcvBankSelect: unsupported("part", 0x08, 0, 0x40),
    pitchEGInitialLevel: unsupported("part", 0x08, 0, 0x69),
    pitchEGAttackTime: unsupported("part", 0x08, 0, 0x6a),
    pitchEGReleaseLevel: unsupported("part", 0x08, 0, 0x6b),
    pitchEGReleaseTime: unsupported("part", 0x08, 0, 0x6c),
    velocityLimitLow: unsupported("part", 0x08, 0, 0x6d),
    velocityLimitHigh: unsupported("part", 0x08, 0, 0x6e),
    bendPitchLowControl: unsupported("part", 0x08, 0, 0x70),
    filterEGDepth: unsupported("part", 0x08, 0, 0x71),
    partEQBass: unsupported("part", 0x08, 0, 0x72),
    partEQTreble: unsupported("part", 0x08, 0, 0x73),
    partEQMidBass: unsupported("part", 0x08, 0, 0x74),
    partEQMidTreble: unsupported("part", 0x08, 0, 0x75),
    partEQBassFrequency: unsupported("part", 0x08, 0, 0x76),
    partEQTrebleFrequency: unsupported("part", 0x08, 0, 0x77),
    partEQMidBassFrequency: unsupported("part", 0x08, 0, 0x78),
    partEQMidTrebleFrequency: unsupported("part", 0x08, 0, 0x79),
    partEQBassQ: unsupported("part", 0x08, 0, 0x7a),
    partEQTrebleQ: unsupported("part", 0x08, 0, 0x7b),
    partEQMidBassQ: unsupported("part", 0x08, 0, 0x7c),
    partEQMidTrebleQ: unsupported("part", 0x08, 0, 0x7d),
    partEQBassShape: unsupported("part", 0x08, 0, 0x7e),
    partEQTrebleShape: unsupported("part", 0x08, 0, 0x7f),

    // MULTI PART for VL (09 nn xx)
    noteAssign: unsupported("part", 0x09, 0, 0x00),
    noteFilter: unsupported("part", 0x09, 0, 0x02),
    pressureControlNumber: unsupported("part", 0x09, 0, 0x03),
    pressureControlDepth: unsupported("part", 0x09, 0, 0x04),
    embouchureControlNumber: unsupported("part", 0x09, 0, 0x05),
    embouchureControlDepth: unsupported("part", 0x09, 0, 0x06),
    tonguingControlNumber: unsupported("part", 0x09, 0, 0x07),
    tonguingControlDepth: unsupported("part", 0x09, 0, 0x08),
    screamControlNumber: unsupported("part", 0x09, 0, 0x09),
    screamControlDepth: unsupported("part", 0x09, 0, 0x0a),
    breathControlNumber: unsupported("part", 0x09, 0, 0x0b),
    breathControlDepth: unsupported("part", 0x09, 0, 0x0c),
    growlControlNumber: unsupported("part", 0x09, 0, 0x0d),
    growlControlDepth: unsupported("part", 0x09, 0, 0x0e),
    throatFormantControlNumber: unsupported("part", 0x09, 0, 0x0f),
    throatFormantControlDepth: unsupported("part", 0x09, 0, 0x10),
    harmonicEnhancerControlNumber: unsupported("part", 0x09, 0, 0x11),
    harmonicEnhancerControlDepth: unsupported("part", 0x09, 0, 0x12),
    dampingControlNumber: unsupported("part", 0x09, 0, 0x13),
    dampingControlDepth: unsupported("part", 0x09, 0, 0x14),
    absorptionControlNumber: unsupported("part", 0x09, 0, 0x15),
    absorptionControlDepth: unsupported("part", 0x09, 0, 0x16),

    // MULTI PART additional (0A nn xx)
    partOutputSelect: unsupported("part", 0x0a, 0, 0x10),
    partHighPassFilterCutoff: unsupported("part", 0x0a, 0, 0x20),
    partHighPassFilterResonance: unsupported("part", 0x0a, 0, 0x21),
    mwHPFControlDepth: unsupported("part", 0x0a, 0, 0x22),
    bendHPFControlDepth: unsupported("part", 0x0a, 0, 0x23),
    catHPFControlDepth: unsupported("part", 0x0a, 0, 0x24),
    patHPFControlDepth: unsupported("part", 0x0a, 0, 0x25),
    ac1HPFControlDepth: unsupported("part", 0x0a, 0, 0x26),
    ac2HPFControlDepth: unsupported("part", 0x0a, 0, 0x27),

    // A/D PART (10 nn xx)
    adInputGain: unsupported("adPart", 0x10, 0, 0x00),
    adBankSelectMSB: unsupported("adPart", 0x10, 0, 0x01),
    adBankSelectLSB: unsupported("adPart", 0x10, 0, 0x02),
    adProgramNumber: unsupported("adPart", 0x10, 0, 0x03),
    adRcvChannel: unsupported("adPart", 0x10, 0, 0x04),
    adVolume: unsupported("adPart", 0x10, 0, 0x0b),
    adPan: unsupported("adPart", 0x10, 0, 0x0e),
    adDryLevel: unsupported("adPart", 0x10, 0, 0x11),
    adChorusSend: unsupported("adPart", 0x10, 0, 0x12),
    adReverbSend: unsupported("adPart", 0x10, 0, 0x13),
    adVariationSend: unsupported("adPart", 0x10, 0, 0x14),
    adRcvProgramChange: unsupported("adPart", 0x10, 0, 0x32),
    adRcvControlChange: unsupported("adPart", 0x10, 0, 0x33),
    adRcvVolume: unsupported("adPart", 0x10, 0, 0x39),
    adRcvPan: unsupported("adPart", 0x10, 0, 0x3a),
    adRcvExpression: unsupported("adPart", 0x10, 0, 0x3b),
    adRcvBankSelect: unsupported("adPart", 0x10, 0, 0x40),
    adAC1ControllerNumber: unsupported("adPart", 0x10, 0, 0x59),
    adAC2ControllerNumber: unsupported("adPart", 0x10, 0, 0x60),

    // A/D SYSTEM (11 00 00)
    adMonoStereoMode: unsupported("global", 0x11, 0x00, 0x00),

    // DRUM SETUP n, note rr (3n rr xx)
    drumKeyAssign: unsupported("drum", 0x30, 0, 0x08),
    drumFilterCutoff: unsupported("drum", 0x30, 0, 0x0b),
    drumFilterResonance: unsupported("drum", 0x30, 0, 0x0c),
    drumEGAttack: unsupported("drum", 0x30, 0, 0x0d),
    drumEGDecay1: unsupported("drum", 0x30, 0, 0x0e),
    drumEGDecay2: unsupported("drum", 0x30, 0, 0x0f),
    drumEQBass: unsupported("drum", 0x30, 0, 0x20),
    drumEQTreble: unsupported("drum", 0x30, 0, 0x21),
    drumEQMidBass: unsupported("drum", 0x30, 0, 0x22),
    drumEQMidTreble: unsupported("drum", 0x30, 0, 0x23),
    drumEQBassFrequency: unsupported("drum", 0x30, 0, 0x24),
    drumEQTrebleFrequency: unsupported("drum", 0x30, 0, 0x25),
    drumEQMidBassFrequency: unsupported("drum", 0x30, 0, 0x26),
    drumEQMidTrebleFrequency: unsupported("drum", 0x30, 0, 0x27),
    drumEQBassQ: unsupported("drum", 0x30, 0, 0x28),
    drumEQTrebleQ: unsupported("drum", 0x30, 0, 0x29),
    drumEQMidBassQ: unsupported("drum", 0x30, 0, 0x2a),
    drumEQMidTrebleQ: unsupported("drum", 0x30, 0, 0x2b),
    drumEQBassShape: unsupported("drum", 0x30, 0, 0x2c),
    drumEQTrebleShape: unsupported("drum", 0x30, 0, 0x2d),
    drumOutputSelect: unsupported("drum", 0x30, 0, 0x40),
    drumHighPassFilterCutoff: unsupported("drum", 0x30, 0, 0x50),
    drumHighPassFilterResonance: unsupported("drum", 0x30, 0, 0x51),
    drumVelocityPitchSense: unsupported("drum", 0x30, 0, 0x60),
    drumVelocityLPFCutoffSense: unsupported("drum", 0x30, 0, 0x61),
    // Bank select MSB, LSB, program and note of the source drum kit
    drumSourceDrumKit: unsupported("drum", 0x30, 0, 0x70, 4),

    // PLUGIN BOARD, board type tt, serial number nn (70 tt nn)
    pluginBoardPartAssign: unsupported("pluginBoard", 0x70, 0, 0)
} as const satisfies Record<
    AnalyzedMessage.XGUnsupportedParameter,
    UnsupportedParameterAddress
>;

/**
 * The address bytes each kind of {@link UnsupportedParameterAddress} keeps from a message, as a mask of the three
 * address bytes packed into one number. The rest are the bytes the kind fills in.
 */
const UNSUPPORTED_ADDRESS_MASKS: Record<
    Exclude<UnsupportedParameterAddress["kind"], "gsPart" | "gsPort">,
    number
> = {
    global: 0x7f_7f_7f,
    part: 0x7f_00_7f,
    insertion: 0x7f_00_7f,
    adPart: 0x7f_00_7f,
    drum: 0x70_00_7f,
    pluginBoard: 0x7f_00_00
};

const UNSUPPORTED_MASKS = [
    ...new Set(Object.values(UNSUPPORTED_ADDRESS_MASKS))
];

const XG_UNSUPPORTED_BY_ADDRESS = new Map<
    number,
    keyof typeof XG_UNSUPPORTED_PARAMETERS
>();
for (const name in XG_UNSUPPORTED_PARAMETERS) {
    const parameter = name as AnalyzedMessage.XGUnsupportedParameter;
    const [a1, a2, a3] = XG_UNSUPPORTED_PARAMETERS[parameter].address;
    XG_UNSUPPORTED_BY_ADDRESS.set((a1 << 16) | (a2 << 8) | a3, parameter);
}

/**
 * Finds the XG parameter without sound at an address, see {@link XG_UNSUPPORTED_PARAMETERS}.
 * @param a1 The first address byte.
 * @param a2 The second address byte.
 * @param a3 The third address byte.
 * @returns The parameter, or undefined if the address isn't one.
 */
export function findXGUnsupportedParameter(a1: number, a2: number, a3: number) {
    const packed = (a1 << 16) | (a2 << 8) | a3;
    for (const mask of UNSUPPORTED_MASKS) {
        const parameter = XG_UNSUPPORTED_BY_ADDRESS.get(packed & mask);
        if (
            parameter !== undefined &&
            UNSUPPORTED_ADDRESS_MASKS[
                XG_UNSUPPORTED_PARAMETERS[parameter].kind
            ] === mask
        )
            return parameter;
    }
    return undefined;
}

/**
 * The GS parameters the synthesizer has no sound for, by their name in the SC-88Pro and SC-8850 manuals
 * (PATCH PART parameters `40 1x xx` and `40 4x xx`, PARTIAL RESERVE `40 01 10`). The analyzer decodes them so a file
 * keeps them, the synthesizer passes them by. Block B (`50`) has the same parameters for the other port of the pair.
 * The receive switches (Rx. BANK SELECT too) are only decoded, the synthesizer ignores them.
 */
export const GS_UNSUPPORTED_PARAMETERS = {
    // PARTIAL RESERVE, one byte for each of the 16 parts
    partialReserve: unsupported("gsPort", 0x40, 0x01, 0x10, 16),
    // REVERB SEND LEVEL TO CHORUS, only the SC-55 manual lists it
    reverbSendToChorus: unsupported("gsPort", 0x40, 0x01, 0x36),

    // PATCH PART (40 1x xx), the receive switches
    rxPitchBend: unsupported("gsPart", 0x40, 0x10, 0x03),
    rxChannelPressure: unsupported("gsPart", 0x40, 0x10, 0x04),
    rxProgramChange: unsupported("gsPart", 0x40, 0x10, 0x05),
    rxControlChange: unsupported("gsPart", 0x40, 0x10, 0x06),
    rxPolyPressure: unsupported("gsPart", 0x40, 0x10, 0x07),
    rxNoteMessage: unsupported("gsPart", 0x40, 0x10, 0x08),
    rxRPN: unsupported("gsPart", 0x40, 0x10, 0x09),
    rxNRPN: unsupported("gsPart", 0x40, 0x10, 0x0a),
    rxModulation: unsupported("gsPart", 0x40, 0x10, 0x0b),
    rxVolume: unsupported("gsPart", 0x40, 0x10, 0x0c),
    rxPanpot: unsupported("gsPart", 0x40, 0x10, 0x0d),
    rxExpression: unsupported("gsPart", 0x40, 0x10, 0x0e),
    rxHold1: unsupported("gsPart", 0x40, 0x10, 0x0f),
    rxPortamento: unsupported("gsPart", 0x40, 0x10, 0x10),
    rxSostenuto: unsupported("gsPart", 0x40, 0x10, 0x11),
    rxSoft: unsupported("gsPart", 0x40, 0x10, 0x12),
    keyboardRangeLow: unsupported("gsPart", 0x40, 0x10, 0x1d),
    keyboardRangeHigh: unsupported("gsPart", 0x40, 0x10, 0x1e),
    rxBankSelect: unsupported("gsPart", 0x40, 0x10, 0x23),
    rxBankSelectLSB: unsupported("gsPart", 0x40, 0x10, 0x24),

    // PATCH PART (40 4x xx)
    outputAssign: unsupported("gsPart", 0x40, 0x40, 0x21)
} as const satisfies Record<
    AnalyzedMessage.GSUnsupportedParameter,
    UnsupportedParameterAddress
>;

const GS_UNSUPPORTED_GLOBAL_BY_ADDRESS = new Map<
    number,
    keyof typeof GS_UNSUPPORTED_PARAMETERS
>();
const GS_UNSUPPORTED_PART_BY_ADDRESS = new Map<
    number,
    keyof typeof GS_UNSUPPORTED_PARAMETERS
>();
for (const name in GS_UNSUPPORTED_PARAMETERS) {
    const parameter = name as AnalyzedMessage.GSUnsupportedParameter;
    const { kind, address } = GS_UNSUPPORTED_PARAMETERS[parameter];
    (kind === "gsPart"
        ? GS_UNSUPPORTED_PART_BY_ADDRESS
        : GS_UNSUPPORTED_GLOBAL_BY_ADDRESS
    ).set((address[1] << 8) | address[2], parameter);
}

/**
 * Finds the GS parameter without sound at an address, see {@link GS_UNSUPPORTED_PARAMETERS}.
 * @param a2 The second address byte, for a part parameter its low nibble is the part and is ignored.
 * @param a3 The third address byte.
 * @returns The parameter, or undefined if the address isn't one.
 */
export function findGSUnsupportedParameter(a2: number, a3: number) {
    return (
        GS_UNSUPPORTED_GLOBAL_BY_ADDRESS.get((a2 << 8) | a3) ??
        GS_UNSUPPORTED_PART_BY_ADDRESS.get(((a2 & 0xf0) << 8) | a3)
    );
}
