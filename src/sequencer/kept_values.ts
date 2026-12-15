import type { MIDIStateTracker } from "../midi/midi_tools/state_tracker/midi_state_tracker";
import type { MIDIMessage } from "../midi/midi_message";
import { MIDIMessageTypes } from "../midi/enums";
import {
    PART_PARAMETER_COUNT,
    PITCH_WHEEL_PARAMETER,
    PRESSURE_PARAMETER
} from "../midi/midi_tools/state_tracker/part_parameters";

/**
 * The kept value slot of a channel's pitch wheel, after the 128 controllers.
 * @internal
 */
export const KEPT_PITCH_WHEEL = 128;
/**
 * The kept value slot of a channel's channel pressure.
 * @internal
 */
export const KEPT_CHANNEL_PRESSURE = 129;
/**
 * The first kept value slot of a channel's poly pressure, one per note.
 * @internal
 */
export const KEPT_POLY_PRESSURE = 130;
const SLOTS_PER_CHANNEL = KEPT_POLY_PRESSURE + 128;

interface KeptSysEx {
    /**
     * The message, sent as it is in the file.
     */
    event: MIDIMessage;
    /**
     * The device port external playback sends it on.
     */
    port: number;
    /**
     * The write counter of its last write, 0 once it is sent.
     */
    counter: number;
}

/**
 * The values the seek keeps instead of sending them at once, each with the counter of its last write.
 * Channel values are kept per absolute channel (the device port and the channel) in numeric slots,
 * SysEx values per numeric key (the device port, device ID, address and length).
 * A kept value is dropped only in three cases: a reset, a later write of the same key, and the superseded skip below.
 * Otherwise the values only ever go out later than in the file and in write order: the last write of a parameter
 * wins whichever form it came in.
 * A message sent at once first sends every kept value up to the newest kept write of a part parameter it writes
 * (a prefix of the write order, which keeps the order). In that prefix a channel value is left out (superseded)
 * when the message writes its parameter on every part that receives the channel (Rx and RX PORT decide which, a
 * channel nothing receives is never superseded). A poly pressure never is, its parameter covers every key.
 * The seek for the synthesizer doesn't use {@link flushFor}: it sends everything kept before every message that goes
 * out at once, because the part guesses (locks and muted channels aren't followed) would put the values in the
 * wrong order, and the synthesizer has no limit on how many messages it takes.
 * @internal
 */
export class KeptValues {
    private readonly tracker;
    /**
     * Sends a message on a device port, given by the seek in {@link start}.
     */
    private send!: (message: number[], port: number) => void;
    private readonly values;
    private readonly counters;
    /**
     * The counter of the newest kept write of each part parameter (`part * PART_PARAMETER_COUNT + parameter`).
     */
    private readonly lastWrite;
    /**
     * The part parameters the message being sent writes, set and cleared around a flush.
     */
    private readonly superseded;
    private readonly sysExByKey = new Map<number, number>();
    /**
     * The kept SysEx, the objects are reused from seek to seek.
     */
    private readonly sysEx = new Array<KeptSysEx>();
    private sysExCount = 0;
    /**
     * The write order: a channel slot, or -1 - the index of a kept SysEx.
     */
    private orderRefs = new Int32Array(1024);
    private orderCounters = new Uint32Array(1024);
    private orderLength = 0;
    private counter = 0;
    /**
     * Everything written at or before this counter is forgotten (a reset).
     */
    private forgottenThrough = 0;

    /**
     * @param tracker The seek's state tracker, its parts decide the sizes and its receivers who a channel value
     * reaches.
     */
    public constructor(tracker: MIDIStateTracker) {
        this.tracker = tracker;
        const count = tracker.parts.length;
        this.values = new Uint16Array(count * SLOTS_PER_CHANNEL);
        this.counters = new Uint32Array(count * SLOTS_PER_CHANNEL);
        this.lastWrite = new Uint32Array(count * PART_PARAMETER_COUNT);
        this.superseded = new Uint8Array(count * PART_PARAMETER_COUNT);
    }

    /**
     * Starts a seek with nothing kept.
     * @param send Sends a message on a device port, to the seek's target.
     */
    public start(send: (message: number[], port: number) => void) {
        this.send = send;
        this.counters.fill(0);
        this.lastWrite.fill(0);
        this.superseded.fill(0);
        this.counter = 0;
        this.forgottenThrough = 0;
        this.orderLength = 0;
        this.clearSysEx();
    }

    /**
     * Forgets everything kept without sending it (a reset makes it meaningless).
     */
    public forgetAll() {
        this.forgottenThrough = this.counter;
        this.orderLength = 0;
        this.clearSysEx();
    }

    /**
     * Sends everything kept in write order.
     */
    public flushAll() {
        this.flush(this.counter);
        this.clearSysEx();
    }

    /**
     * Before a message that goes out at once: sends the kept values up to the newest kept write of a part
     * parameter the message writes. A channel value in there is left out when the message writes its parameter
     * on the channel's part, the message replaces it.
     * @param written The part parameters the message writes (the tracker's result).
     */
    public flushFor(written: readonly number[]) {
        let through = 0;
        for (const parameter of written)
            through = Math.max(through, this.lastWrite[parameter]);
        if (through <= this.forgottenThrough) return;
        const superseded = this.superseded;
        for (const parameter of written) superseded[parameter] = 1;
        try {
            this.flush(through, true);
        } finally {
            for (const parameter of written) superseded[parameter] = 0;
        }
    }

    /**
     * Keeps a channel value, replacing the one kept in the same slot.
     * @param channel The absolute channel.
     * @param slot The controller number or one of the KEPT_ slots.
     * @param value The value.
     * @param written The part parameters the message wrote (the tracker's result).
     */
    public writeChannel(
        channel: number,
        slot: number,
        value: number,
        written: readonly number[]
    ) {
        const index = channel * SLOTS_PER_CHANNEL + slot;
        const counter = ++this.counter;
        this.values[index] = value;
        this.counters[index] = counter;
        this.push(index, counter, written);
    }

    /**
     * Keeps a SysEx value, replacing the one kept with the same key.
     * @param key The numeric key of the device port, device ID, address and length.
     * @param event The message.
     * @param port The device port external playback sends it on.
     * @param written The part parameters the message wrote (the tracker's result).
     */
    public writeSysEx(
        key: number,
        event: MIDIMessage,
        port: number,
        written: readonly number[]
    ) {
        const counter = ++this.counter;
        let index = this.sysExByKey.get(key);
        if (index === undefined) {
            index = this.sysExCount++;
            this.sysExByKey.set(key, index);
            if (index === this.sysEx.length)
                this.sysEx.push({ event, port, counter });
        }
        const kept = this.sysEx[index];
        kept.event = event;
        kept.port = port;
        kept.counter = counter;
        this.push(-1 - index, counter, written);
    }

    /**
     * Sends the values written at or before a counter in write order.
     * @param through The counter of the last value to send.
     * @param skipSuperseded If a channel value whose parameter the message being sent writes on the channel's part
     * is left out (see {@link flushFor}).
     */
    private flush(through: number, skipSuperseded = false) {
        const refs = this.orderRefs;
        const counters = this.orderCounters;
        let i = 0;
        for (; i < this.orderLength && counters[i] <= through; i++) {
            const ref = refs[i];
            if (!this.isStillKept(ref, counters[i])) continue;
            if (ref < 0) {
                const kept = this.sysEx[-1 - ref];
                kept.counter = 0;
                this.send(Array.from(kept.event.toBytes()), kept.port);
                continue;
            }
            this.counters[ref] = 0;
            if (!skipSuperseded || !this.isSuperseded(ref)) this.emit(ref);
        }
        refs.copyWithin(0, i, this.orderLength);
        counters.copyWithin(0, i, this.orderLength);
        this.orderLength -= i;
    }

    /**
     * If the message being sent writes a channel value's parameter on every part that receives the channel.
     * @param ref The channel slot.
     */
    private isSuperseded(ref: number) {
        const channel = Math.floor(ref / SLOTS_PER_CHANNEL);
        const slot = ref % SLOTS_PER_CHANNEL;
        let parameter: number;
        if (slot < KEPT_PITCH_WHEEL) parameter = slot;
        else if (slot === KEPT_PITCH_WHEEL) parameter = PITCH_WHEEL_PARAMETER;
        else if (slot === KEPT_CHANNEL_PRESSURE) parameter = PRESSURE_PARAMETER;
        // The poly pressure is one parameter for every key, a message can't tell which key it replaces
        else return false;
        const receivers = this.tracker.receiversOf(channel);
        // Reaching no part it changes nothing, it still goes out like in the file
        if (receivers.length === 0) return false;
        for (const part of receivers)
            if (this.superseded[part * PART_PARAMETER_COUNT + parameter] === 0)
                return false;
        return true;
    }

    private push(ref: number, counter: number, written: readonly number[]) {
        for (const parameter of written) this.lastWrite[parameter] = counter;
        if (this.orderLength === this.orderRefs.length) {
            // Rewritten values leave stale entries, drop them in place first
            const refs = this.orderRefs;
            const counters = this.orderCounters;
            let length = 0;
            for (let i = 0; i < this.orderLength; i++) {
                if (!this.isStillKept(refs[i], counters[i])) continue;
                refs[length] = refs[i];
                counters[length++] = counters[i];
            }
            this.orderLength = length;
            if (length * 2 > refs.length) {
                const grownRefs = new Int32Array(refs.length * 2);
                grownRefs.set(refs);
                this.orderRefs = grownRefs;
                const grownCounters = new Uint32Array(counters.length * 2);
                grownCounters.set(counters);
                this.orderCounters = grownCounters;
            }
        }
        this.orderRefs[this.orderLength] = ref;
        this.orderCounters[this.orderLength++] = counter;
    }

    private clearSysEx() {
        this.sysExByKey.clear();
        this.sysExCount = 0;
    }

    private isStillKept(ref: number, counter: number) {
        if (counter <= this.forgottenThrough) return false;
        if (ref >= 0) return this.counters[ref] === counter;
        const index = -1 - ref;
        return index < this.sysExCount && this.sysEx[index].counter === counter;
    }

    private emit(ref: number) {
        const channel = Math.floor(ref / SLOTS_PER_CHANNEL);
        const slot = ref % SLOTS_PER_CHANNEL;
        const value = this.values[ref];
        const port = channel >> 4;
        const midiChannel = channel & 0x0f;
        if (slot < KEPT_PITCH_WHEEL)
            this.send(
                [MIDIMessageTypes.controllerChange | midiChannel, slot, value],
                port
            );
        else if (slot === KEPT_PITCH_WHEEL)
            this.send(
                [
                    MIDIMessageTypes.pitchWheel | midiChannel,
                    value & 0x7f,
                    value >> 7
                ],
                port
            );
        else if (slot === KEPT_CHANNEL_PRESSURE)
            this.send(
                [MIDIMessageTypes.channelPressure | midiChannel, value],
                port
            );
        else
            this.send(
                [
                    MIDIMessageTypes.polyPressure | midiChannel,
                    slot - KEPT_POLY_PRESSURE,
                    value
                ],
                port
            );
    }
}
