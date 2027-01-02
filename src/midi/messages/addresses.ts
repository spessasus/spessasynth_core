/**
 * Converts GS part number to MIDI channel number.
 * @param part The part number.
 * @returns The MIDI Channel number.
 */
export function gsPartToChannel(part: number) {
    return [9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][part % 16];
}

/**
 * Converts MIDI channel number to GS "part number".
 * @param channel The MIDI channel number.
 * @returns The GS part number.
 */
export function channelToGSPart(channel: number) {
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10, 11, 12, 13, 14, 15][channel % 16];
}

/**
 * The channel a GS part address reaches, seen from the sender's port, like the hardware.
 * Each group of 4 ports works like an SC-8850: block A (40) reaches the sender's own parts,
 * block B (50, and 51-5F like it) reaches the other port of the pair A/B from position 0 or 1
 * and nothing from positions 2 and 3.
 * The synthesizer and the SysEx analyzer resolve GS parts here.
 * @param block The address byte: 0x40 (block A) or 0x50-0x5F (block B).
 * @param part The part number (the low nibble of the address).
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function gsPartAddress(block: number, part: number, senderPort: number) {
    if (senderPort < 0) return -1;
    let port = senderPort;
    if ((block & 0xf0) === 0x50) {
        const position = senderPort & 3;
        if (position >= 2) return -1;
        port = position === 0 ? senderPort + 1 : senderPort - 1;
    }
    return port * 16 + gsPartToChannel(part);
}

/**
 * The part a GS CHANNEL MSG RX PORT message (00 01 bb) reaches: bb is a part of the sender's group of 4 ports,
 * its high nibble the port in the group and its low nibble the GS part number.
 * @param bb The address byte.
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function gsRxPortAddress(bb: number, senderPort: number) {
    return senderPort < 0 || bb > 0x3f
        ? -1
        : xgGroupBase(senderPort) + (bb >> 4) * 16 + gsPartToChannel(bb & 0x0f);
}

/**
 * The GS block that addresses a channel from a port, the inverse of {@link gsPartAddress}.
 * @param channel The channel.
 * @param senderPort The port the message is sent on.
 * @returns 0x40 for the sender's own parts, 0x50 for the other port of the pair A/B in its group,
 * or -1 if no GS message from that port reaches the channel.
 * @internal
 */
export function gsBlockFor(channel: number, senderPort: number) {
    if (senderPort < 0) return -1;
    const port = channel >> 4;
    if (port === senderPort) return 0x40;
    return port >> 2 === senderPort >> 2 &&
        (port & 3) <= 1 &&
        (senderPort & 3) <= 1
        ? 0x50
        : -1;
}

/**
 * The channel a GS part receives on (Rx. channel): a channel on the port the part listens to, -1 for OFF.
 * @param value The Rx. channel value. 0x10 and anything above it is OFF (verified on hardware).
 * @param rxPort The port the part listens to.
 * @internal
 */
export function gsRxAddress(value: number, rxPort: number) {
    return value >= 0x10 ? -1 : rxPort * 16 + value;
}

/**
 * The channel an XG part number reaches. XG part numbers count from the sender's group of 4 ports.
 * @param part The part number, 00-3F (40-7F reach nothing).
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function xgPartAddress(part: number, senderPort: number) {
    return senderPort < 0 || part > 0x3f ? -1 : xgGroupBase(senderPort) + part;
}

/**
 * The channel an XG part receives on (Rcv CHANNEL), counted from the sender's group of 4 ports.
 * @param value The Rcv CHANNEL value: 00-3F a channel, 7F is OFF, 40-7E are ignored.
 * @param senderPort The port the message came from.
 * @returns The channel, -1 for OFF, or undefined if the value is ignored (the part keeps its channel).
 * @internal
 */
export function xgRxAddress(value: number, senderPort: number) {
    if (value === 0x7f) return -1;
    if (value >= 0x40) return undefined;
    return xgGroupBase(Math.max(senderPort, 0)) + value;
}

/**
 * The first channel of a port's group of 4 ports, where XG part numbers start counting.
 * @param port The port.
 * @internal
 */
export function xgGroupBase(port: number) {
    return (port >> 2) * 64;
}

/**
 * Decides if a GS CHANNEL MSG RX PORT value is received: 0-3 pick a port of the group, other values are ignored
 * (the part keeps its port).
 * @param value The RX PORT value.
 * @internal
 */
export function acceptsRxPort(value: number) {
    return value >= 0 && value <= 3;
}

/**
 * The port a GS CHANNEL MSG RX PORT value picks: the value is a port of the sender's group of 4 ports.
 * @param senderPort The port the message came from.
 * @param value The RX PORT value (0-3, see acceptsRxPort).
 * @internal
 */
export function rxPortFromSender(senderPort: number, value: number) {
    return xgGroupBase(senderPort) / 16 + value;
}
