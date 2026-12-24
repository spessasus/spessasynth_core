import {
    type ChannelMIDIParameter,
    type GlobalMIDIParameter,
    MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes,
    type MIDISystem,
    MIDIUtils as MIDIUtilities,
    type AnalyzedMessage
} from "../../src";
import { fillWithDefaults } from "../../src/utils/fill_with_defaults";
import { arrayToHexString } from "../../src/utils/other";
import { CHANNEL_MESSAGE_PARAMETERS } from "../../src/midi/midi_tools/sysex_data";

class EFXTest {
    private readonly builder;

    public constructor(
        builder: MIDITestMaker,
        channel: number,
        msb: number,
        lsb: number
    ) {
        this.builder = builder;

        // Type
        this.builder.gs(0x40, 0x03, 0x00, [msb, lsb]);
        // EFX to channel
        this.builder.gs(
            0x40,
            0x40 | MIDIUtilities.channelToGSPart(channel),
            0x22,
            [1]
        );
        // No reverb
        this.builder.gs(0x40, 0x03, 0x17, [0]);
    }

    public testEqAndLevel() {
        // Low gain
        this.sweepParam(0x13, 52, 76);
        // Hi gain
        this.sweepParam(0x14, 52, 76);
        // Level
        this.sweepParam(0x16, 0, 127, 480, 16);
        return this;
    }

    public sweepParam(
        parameter: number,
        from: number,
        to: number,
        tickStep = 480,
        dataStep = 1
    ) {
        this.builder.sweepGS(
            0x40,
            0x03,
            parameter,
            from,
            to,
            tickStep,
            dataStep
        );
        return this;
    }

    public setParam(parameter: number, value: number) {
        this.builder.gs(0x40, 0x03, parameter, [value]);
        return this;
    }
}

/**
 * A change of an effect parameter, with its name for the text event.
 */
type EffectChange = readonly [parameter: number, value: number, name: string];

interface MIDITestOptions {
    startTicks: number;
    timeDivision: number;
    tempo: number;
    channel: number;
    system: MIDISystem;
}

const DEFAULT_MIDI_TEST_OPTIONS: MIDITestOptions = {
    startTicks: 480,
    timeDivision: 480,
    tempo: 120,
    channel: 0,
    system: "gs"
};

export class MIDITestMaker extends MIDIBuilder {
    private ticks;
    private readonly track;
    private channel;
    private system;

    public constructor(
        name: string,
        options: Partial<MIDITestOptions> = DEFAULT_MIDI_TEST_OPTIONS
    ) {
        const o = fillWithDefaults(options, DEFAULT_MIDI_TEST_OPTIONS);
        super({
            name,
            timeDivision: o.timeDivision,
            initialTempo: o.tempo
        });
        this.channel = o.channel;
        this.ticks = o.startTicks;
        this.fileName = name.replaceAll(" ", "_").toLowerCase();
        this.system = o.system;
        this.track = this.tracks[0];
        // Add after MIDIBuilder stuff (track name + port)
        this.track.pushEvents(MIDIUtilities.reset(0, o.system));
    }

    public switchChannel(channel: number) {
        this.channel = channel;
        return this;
    }

    /**
     * Sends the next events to another MIDI port, which has its own 16 channels.
     */
    public switchPort(port: number) {
        this.addEvent(this.ticks, 0, MIDIMessageTypes.midiPort, [port]);
        return this;
    }

    public reset(system: MIDISystem) {
        this.text(`${system.toUpperCase()} RESET`);
        this.track.pushEvents(MIDIUtilities.reset(this.ticks, system));
        this.system = system;
        return this.wait(480);
    }

    public setGlobalMIDIParameter<P extends keyof GlobalMIDIParameter>(
        parameter: P,
        value: GlobalMIDIParameter[P]
    ) {
        this.track.pushEvents(
            ...MIDIUtilities.fromAnalyzedMessage(
                {
                    type: "Global MIDI Param",
                    parameter,
                    value
                } as AnalyzedMessage.GlobalMIDIParam,
                { ticks: this.ticks, preferredSystem: this.system }
            )
        );
        return this;
    }

    public setChannelMIDIParameter<P extends keyof ChannelMIDIParameter>(
        parameter: P,
        value: ChannelMIDIParameter[P]
    ) {
        // A parameter with a channel message is sent as one, the rest as a part SysEx.
        // Random pan on has no channel message
        const address =
            CHANNEL_MESSAGE_PARAMETERS.has(parameter) &&
            !(parameter === "randomPan" && value)
                ? { channel: this.channel }
                : { part: this.channel };
        this.track.pushEvents(
            ...MIDIUtilities.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    ...address,
                    parameter,
                    value
                } as AnalyzedMessage.ChannelMIDIParam,
                { ticks: this.ticks, preferredSystem: this.system }
            )
        );
        return this;
    }

    public efx(typeMSB: number, typeLSB: number) {
        return new EFXTest(this, this.channel, typeMSB, typeLSB);
    }

    public cc(controller: MIDIController, value: number) {
        super.controllerChange(this.ticks, 0, this.channel, controller, value);
        return this;
    }

    /**
     *
     * @param value 14-bit
     */
    public pitch(value: number) {
        super.pitchWheel(this.ticks, 0, this.channel, value);
        return this;
    }

    /**
     * Poly Pressure
     * @param midiNote
     * @param value
     */
    public poly(midiNote: number, value: number) {
        super.polyPressure(this.ticks, 0, this.channel, midiNote, value);
        return this;
    }

    /**
     * Channel pressure
     * @param value
     */
    public pressure(value: number) {
        super.channelPressure(this.ticks, 0, this.channel, value);
        return this;
    }

    public text(text: string) {
        const enc = new TextEncoder();
        super.addEvent(
            this.ticks,
            0,
            MIDIMessageTypes.text,
            enc.encode(text + "\n")
        );
        return this;
    }

    /**
     * Changes the tempo from here on.
     * @param bpm The beats per minute.
     */
    public tempo(bpm: number) {
        this.setTempo(this.ticks, bpm);
        return this;
    }

    public wait(ticks: number) {
        this.ticks += ticks;
        return this;
    }

    public note(midiNote: number, velocity: number, duration = 480) {
        return this.noteOn(midiNote, velocity).wait(duration).noteOff(midiNote);
    }

    /**
     * Plays a chord, one second at 120 BPM.
     * @param key The lowest key.
     * @param velocity The velocity.
     */
    public chord(key = 60, velocity = 100) {
        const keys = [key, key + 4, key + 7];
        for (const k of keys) this.noteOn(k, velocity);
        this.wait(720);
        for (const k of keys) this.noteOff(k);
        return this.wait(240);
    }

    /**
     * Plays the same four notes and a chord every time, two seconds at 120 BPM.
     * @param key The lowest key.
     */
    public riff(key = 48) {
        for (const step of [0, 7, 12, 16]) this.note(key + step, 100, 240);
        return this.chord(key + 12);
    }

    /**
     * Plays a note on channel 1 and the same or another one on channel 2, one second at 120 BPM.
     * Two notes with the same pitch add up. If one of them is only a few cents off, they beat.
     * So the loudness shows every change of the pitch on channel 1, as long as channel 2 stays as it is.
     * @param key The key on channel 1.
     * @param otherKey The key on channel 2.
     */
    public playPair(key = 60, otherKey = key) {
        this.switchChannel(1).noteOn(otherKey, 100);
        this.switchChannel(0).note(key, 100, 720);
        this.switchChannel(1).noteOff(otherKey);
        return this.switchChannel(0).wait(240);
    }

    /**
     * Plays a riff through a GS insertion effect, then a chord after each change of a parameter.
     * @param typeMSB The first byte of the type.
     * @param typeLSB The second byte of the type.
     * @param name The name of the effect.
     * @param changes The changes, one on top of the other: the address of the parameter, its value and a name.
     */
    public playEFX(
        typeMSB: number,
        typeLSB: number,
        name: string,
        changes: EffectChange[]
    ) {
        this.text(name);
        const efx = this.efx(typeMSB, typeLSB);
        return this.playChanges(name, changes, (parameter, value) =>
            efx.setParam(parameter, value)
        );
    }

    /**
     * Plays a riff through the XG variation effect, then a chord after each change of a parameter.
     * @param typeMSB The first byte of the type.
     * @param typeLSB The second byte of the type.
     * @param name The name of the effect.
     * @param changes The changes, one on top of the other: the number of the parameter (1 to 16), its value and a name.
     */
    public playVariation(
        typeMSB: number,
        typeLSB: number,
        name: string,
        changes: EffectChange[]
    ) {
        this.text(name).xg(0x02, 0x01, 0x40, [typeMSB, typeLSB]);
        return this.playChanges(name, changes, (parameter, value) =>
            // The first 10 have two bytes, the others one
            parameter <= 10
                ? this.xg(0x02, 0x01, 0x40 + 2 * parameter, [
                      value >> 7,
                      value & 0x7f
                  ])
                : this.xg(0x02, 0x01, 0x65 + parameter, [value])
        );
    }

    public sweepGS(
        a1: number,
        a2: number,
        a3: number,
        from: number,
        to: number,
        tickStep = 480,
        dataStep = 1
    ) {
        let data = from;
        while (data <= to) {
            this.text(
                `GS sweep ${arrayToHexString([a1, a2, a3])} = ${Math.min(data, to).toString(16)}`
            );
            this.gs(a1, a2, a3, [Math.min(data, to)]);
            this.ticks += tickStep;
            data += dataStep;
        }
        this.gs(a1, a2, a3, [Math.min(data, to)]);

        return this;
    }

    public sweepCC(
        cc: MIDIController,
        from: number,
        to: number,
        tickStep = 480,
        dataStep = 1
    ) {
        const step = Math.abs(dataStep);

        let data = from;
        if (from <= to) {
            while (data <= to) {
                this.text(`CC Sweep ${cc} = ${data}`);
                this.cc(cc, data);
                this.ticks += tickStep;
                data += step;
            }
        } else {
            while (data >= to) {
                this.text(`CC Sweep ${cc} = ${data}`);
                this.cc(cc, data);
                this.ticks += tickStep;
                data -= step;
            }
        }

        return this;
    }

    /**
     * Range supports 7-bit only
     * @param nrpn
     * @param from 7-bit
     * @param to 7-bit
     * @param tickStep
     * @param dataStep
     */
    public sweepNrpn(
        nrpn: number,
        from: number,
        to: number,
        tickStep = 480,
        dataStep = 1
    ) {
        const step = Math.abs(dataStep);

        let data = from;
        if (from <= to) {
            while (data <= to) {
                this.text(`NRPN Sweep ${nrpn.toString(16)} = ${data}`);
                this.nrpn(nrpn, data);
                this.ticks += tickStep;
                data += step;
            }
        } else {
            while (data >= to) {
                this.text(`NRPN Sweep ${nrpn.toString(16)} = ${data}`);
                this.nrpn(nrpn, data);
                this.ticks += tickStep;
                data -= step;
            }
        }

        return this;
    }

    public sweepPitch(from: number, to: number, tickStep = 480, dataStep = 1) {
        const step = Math.abs(dataStep);

        let data = from;
        if (from <= to) {
            while (data <= to) {
                this.pitch(data);
                this.ticks += tickStep;
                data += step;
            }
        } else {
            while (data >= to) {
                this.pitch(data);
                this.ticks += tickStep;
                data -= step;
            }
        }

        return this;
    }

    /**
     * Executes a single program change message.
     * @param program The MIDI program number.
     */
    public programChangeOnly(program: number) {
        super.programChange(this.ticks, 0, this.channel, program);
        return this;
    }

    public programChange(msb: number, lsb: number, program: number) {
        this.text(`Program change ${msb}:${lsb} - ${program}`);
        this.cc(MIDIControllers.bankSelectLSB, lsb);
        this.cc(MIDIControllers.bankSelect, msb);
        return this.programChangeOnly(program);
    }

    public init(
        msb: number,
        lsb: number,
        program: number,
        options: {
            reverbDepth?: number;
            mainVolume?: number;
            vibratoDepth?: number;
            brightness?: number;
            chorusDepth?: number;
            variationDepth?: number;
        } = {}
    ) {
        const {
            reverbDepth = 0,
            mainVolume = 127,
            vibratoDepth = 0,
            brightness = 64,
            chorusDepth = 0,
            variationDepth = 0
        } = options;
        return this.programChange(msb, lsb, program)
            .cc(MIDIControllers.reverbDepth, reverbDepth)
            .cc(MIDIControllers.mainVolume, mainVolume)
            .cc(MIDIControllers.vibratoDepth, vibratoDepth)
            .cc(MIDIControllers.brightness, brightness)
            .cc(MIDIControllers.chorusDepth, chorusDepth)
            .cc(MIDIControllers.variationDepth, variationDepth);
    }

    public noteOff(midiNote: number) {
        super.noteOff(this.ticks, 0, this.channel, midiNote);
        return this;
    }

    public noteOn(midiNote: number, velocity: number) {
        super.noteOn(this.ticks, 0, this.channel, midiNote, velocity);
        return this;
    }

    /**
     * Sends any other system exclusive.
     * @param data The message without its first byte, F0.
     */
    public sysEx(data: number[]) {
        this.systemExclusive(this.ticks, 0, data);
        return this;
    }

    public gs(a1: number, a2: number, a3: number, data: number[]) {
        return this.sysEx(MIDIUtilities.gs(a1, a2, a3, data));
    }

    public xg(a1: number, a2: number, a3: number, data: number[]) {
        return this.sysEx(MIDIUtilities.xg(a1, a2, a3, data));
    }

    public rpn(rpn: number, value: number) {
        this.text(`RPN ${rpn.toString(16)} = ${value.toString(16)}`);
        this.registeredParameter(this.ticks, 0, this.channel, rpn, value);
        return this;
    }

    /**
     * Value is 7-bit only
     * @param nrpn
     * @param value 7-bit only
     */
    public nrpn(nrpn: number, value: number) {
        this.nonRegisteredParameter(
            this.ticks,
            0,
            this.channel,
            nrpn,
            value << 7
        );
        return this;
    }

    /**
     * Sends an NRPN with a 14-bit value that counts from the center, like those of the AWE32 and of SoundFont 2.
     * @param nrpn The number of the parameter.
     * @param offset The distance from the center, -8192 to 8191.
     */
    public nrpnOffset(nrpn: number, offset: number) {
        this.nonRegisteredParameter(
            this.ticks,
            0,
            this.channel,
            nrpn,
            8192 + offset
        );
        return this;
    }

    /**
     * Finishes the song.
     */
    public make() {
        // Wait a little
        this.wait(960).cc(1, 1);
        this.flush();
        return this;
    }

    private playChanges(
        name: string,
        changes: EffectChange[],
        set: (parameter: number, value: number) => void
    ) {
        this.riff();
        for (const [parameter, value, change] of changes) {
            this.text(`${name}, ${change}`);
            set(parameter, value);
            this.chord();
        }
        return this;
    }
}
