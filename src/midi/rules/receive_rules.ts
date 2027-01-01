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
