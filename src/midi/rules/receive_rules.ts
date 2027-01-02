/**
 * Builds the receive table: which parts receive each absolute channel number.
 * The lists are new on every build, never cleared in place: a caller may still be going through
 * an old list (an event listener can change the routing while a message is delivered).
 * @param parts The parts.
 * @param rxChannelOf The absolute receive channel of a part, -1 is OFF.
 * @param table The table to fill, table[rx] lists the parts receiving channel rx.
 * @internal
 */
export function buildReceiveTable<T>(
    parts: readonly T[],
    rxChannelOf: (part: T) => number,
    table: T[][]
) {
    table.length = 0;
    for (const part of parts) {
        const rx = rxChannelOf(part);
        // -1 is OFF
        if (rx < 0) continue;
        (table[rx] ??= new Array<T>()).push(part);
    }
}

/**
 * The port a part listens to after a reset: the port of its own channel.
 * GS Rx picks a channel on this port.
 * @param channel The absolute channel number.
 * @internal
 */
export function defaultRxPort(channel: number) {
    return channel >> 4;
}

/**
 * The receive channel a part starts with: its own channel.
 * @param channel The absolute channel number.
 * @internal
 */
export function defaultRxChannel(channel: number) {
    return channel;
}

/**
 * The receive channel of a part after RX PORT moved it: the same channel number on the new port, OFF stays OFF.
 * @param rxChannel The part's absolute receive channel, -1 is OFF.
 * @param rxPort The new port the part listens to.
 * @internal
 */
export function rxChannelAfterRxPort(rxChannel: number, rxPort: number) {
    return rxChannel === -1 ? -1 : rxPort * 16 + (rxChannel % 16);
}

/**
 * The absolute receive channel an Rx CHANNEL message sets.
 * GS counts the channel on the port the part listens to, XG gives it absolute, OFF (-1) stays OFF.
 * @param value The value of the analyzed entry (absolute, -1 is OFF) or the GS channel number.
 * @param relative If the value counts on the port the part listens to (GS).
 * @param rxPort The port the part listens to.
 * @internal
 */
export function rxChannelFromEntry(
    value: number,
    relative: boolean,
    rxPort: number
) {
    return relative && value >= 0 ? rxPort * 16 + value : value;
}
