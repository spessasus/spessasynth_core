// Assertion tests for MIDI port routing in BasicMIDI and the sequencer (playback and seeking).
// Usage: npx tsx tests/midi/port_routing_test.ts
import {
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

// Plays the file for a second and seeks a fresh sequencer near the end, returns both synths
function run(midi: BasicMIDI) {
    const parsed = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
    const play = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(play);
    // Real playback from the start, skipping to the first note would seek
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 400; i++) {
        seq.processTick();
        play.process(l, r, 0, 128);
    }
    const seek = new SpessaSynthProcessor(44_100);
    const seq2 = new SpessaSynthSequencer(seek);
    seq2.loadNewSongList([parsed]);
    seq2.currentTime = parsed.duration * 0.9;
    return { parsed, synths: [play, seek] as const };
}
const port = (m: MIDIBuilder, track: number, ticks: number, p: number) =>
    m.addEvent(ticks, track, MIDIMessageTypes.midiPort, [p]);

// 1. MuseScore: the channel setup is on a track without notes, its port event comes after the setup.
// Testcase: musescore/Undertale_Yellow_OST.mid ("Harpsichord" setup track for port B)
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("A notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addTrack("B setup", 1);
    m.programChange(0, 2, 3, 6);
    // Move the port event after the setup, like MuseScore writes it
    const setup = m.tracks[2];
    const portIndex = setup.events.findIndex(
        (e) => e.statusByte === MIDIMessageTypes.midiPort
    );
    const portEvent = setup.events[portIndex];
    setup.deleteEvent(portIndex);
    setup.pushEvents(portEvent);
    m.addTrack("B notes", 1);
    m.noteOn(0, 3, 3, 60, 100);
    m.noteOff(240, 3, 3, 60);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "1. the setup track starts on its first port",
        parsed.tracks[2].port === 1,
        `port ${parsed.tracks[2].port}`
    );
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `1. the setup reaches port B (${label})`,
            s.midiChannels[16 + 3].patch.program === 6 &&
                s.midiChannels[3].patch.program === 0,
            `B ${s.midiChannels[16 + 3].patch.program}, A ${s.midiChannels[3].patch.program}`
        );
    }
}

// 2. A port without notes gets no channels: its voice messages and part SysEx are dropped,
// But a reset there resets the whole device, like on real hardware (verified on 88emu).
// Testcase: KYCMID/43551.KYC.mid (a reset and part setup for an unused port B after port A's)
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    // Conductor: port A reset and drum part 11, then the same for port B
    port(m, 0, 0, 0);
    m.tracks[0].pushEvents(
        MIDIUtils.reset(0, "gs"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 10,
                parameter: "drumMap",
                value: 2
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    port(m, 0, 0, 1);
    m.tracks[0].pushEvents(
        MIDIUtils.reset(0, "gs"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 10,
                parameter: "drumMap",
                value: 1
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    port(m, 0, 0, 0);
    m.addTrack("A notes", 0);
    m.noteOn(480, 1, 10, 36, 100);
    m.noteOff(720, 1, 10, 36);
    // A device control track on port 12 (no notes)
    m.addTrack("Effect Control", 12);
    m.programChange(0, 2, 0, 40);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "2. only the port with notes has channels",
        parsed.getPortOffset(0) === 0 &&
            parsed.getPortOffset(1) === undefined &&
            parsed.getPortOffset(12) === undefined,
        `${parsed.getPortOffset(0)} ${parsed.getPortOffset(1)} ${parsed.getPortOffset(12)}`
    );
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `2. port B's reset clears port A's drum part, port B's part SysEx and port 12 don't reach it (${label})`,
            s.midiChannels.length === 16 &&
                s.midiChannels[10].midiParameters.drumMap === 0 &&
                s.midiChannels[0].patch.program === 0,
            `channels ${s.midiChannels.length}, map ${s.midiChannels[10].midiParameters.drumMap}, program ${s.midiChannels[0].patch.program}`
        );
    }
}

// 3. A track switching ports: the lower port gets the first offset, the switch is followed.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("switch", 0);
    m.programChange(0, 1, 2, 10);
    m.noteOn(0, 1, 2, 60, 100);
    m.noteOff(240, 1, 2, 60);
    port(m, 1, 480, 1);
    m.programChange(480, 1, 2, 20);
    m.noteOn(480, 1, 2, 62, 100);
    m.noteOff(720, 1, 2, 62);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "3. the first port gets channels 0 to 15",
        parsed.tracks[1].port === 0 &&
            parsed.getPortOffset(0) === 0 &&
            parsed.getPortOffset(1) === 16,
        `port ${parsed.tracks[1].port}, offsets ${parsed.getPortOffset(0)} ${parsed.getPortOffset(1)}`
    );
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `3. each port gets its own program (${label})`,
            s.midiChannels[2].patch.program === 10 &&
                s.midiChannels[18].patch.program === 20,
            `${s.midiChannels[2].patch.program} ${s.midiChannels[18].patch.program}`
        );
    }
}

// 4. A MIDI Port event without data is ignored, it does not mute the rest of its track.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addEvent(300, 1, MIDIMessageTypes.midiPort, []);
    m.programChange(480, 1, 0, 30);
    m.noteOn(480, 1, 0, 62, 100);
    m.noteOff(720, 1, 0, 62);
    m.flush();
    const { synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `4. the program change after an empty port event still plays (${label})`,
            s.midiChannels[0].patch.program === 30,
            String(s.midiChannels[0].patch.program)
        );
    }
}

// 5. External playback: a port without notes only sends fully global SysEx (like a reset), nothing else.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    port(m, 0, 0, 1);
    m.tracks[0].pushEvents(
        MIDIUtils.reset(0, "gs"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 10,
                parameter: "drumMap",
                value: 2
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    m.addTrack("A notes", 0);
    m.noteOn(480, 1, 0, 60, 100);
    m.noteOff(720, 1, 0, 60);
    m.addTrack("B controls", 1);
    m.programChange(0, 2, 0, 40);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const seq = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    seq.externalMIDIPlayback = true;
    const sent = new Array<number[]>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data.message);
    };
    seq.loadNewSongList([parsed]);
    seq.play();
    for (let i = 0; i < 400; i++) seq.processTick();
    const sysEx = sent.filter((msg) => msg[0] === 0xf0);
    // The song loops, so the reset may go out more than once
    const isReset = (msg: number[]) =>
        MIDIUtils.analyzeSysEx(msg.slice(1)).some(
            (r) => r.type === "Global MIDI Param" && r.parameter === "system"
        );
    const program = sent.some((msg) => (msg[0] & 0xf0) === 0xc0);
    check(
        "5. only the reset goes out from port B, no part SysEx and no program change",
        sysEx.length > 0 && sysEx.every((msg) => isReset(msg)) && !program,
        `SysEx ${sysEx.length}, all resets ${sysEx.every((msg) => isReset(msg))}, program ${program}`
    );
}

// 6. No track with notes names a port: a setup track's port says nothing about routing, its setup reaches the notes.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("setup", 1);
    m.programChange(0, 1, 0, 40);
    m.addTrack("piano", 0);
    // The note track has no port event at all
    const piano = m.tracks[2];
    piano.deleteEvent(
        piano.events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.midiPort
        )
    );
    m.noteOn(0, 2, 0, 60, 100);
    m.noteOff(240, 2, 0, 60);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "6. the file is not multi-port",
        !parsed.isMultiPort,
        `isMultiPort ${parsed.isMultiPort}`
    );
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `6. the setup reaches the notes (${label})`,
            s.midiChannels.length === 16 &&
                s.midiChannels[0].patch.program === 40,
            `channels ${s.midiChannels.length}, program ${s.midiChannels[0].patch.program}`
        );
    }
}

// 7. A track without a port event uses the lowest port that plays notes,
// Not a starting port that a track switched away from before its notes.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("starts on 0, plays on 1", 0);
    port(m, 1, 0, 1);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addTrack("port 2", 2);
    m.noteOn(0, 2, 1, 62, 100);
    m.noteOff(240, 2, 1, 62);
    m.addTrack("no port", 0);
    const noPort = m.tracks[3];
    noPort.deleteEvent(
        noPort.events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.midiPort
        )
    );
    m.noteOn(0, 3, 2, 64, 100);
    m.noteOff(240, 3, 2, 64);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "7. the track without a port uses port 1, and port 0 gets no channels",
        parsed.tracks[3].port === 1 &&
            parsed.getPortOffset(1) !== undefined &&
            parsed.getPortOffset(0) === undefined,
        `port ${parsed.tracks[3].port}, offsets ${parsed.getPortOffset(0)} ${parsed.getPortOffset(1)} ${parsed.getPortOffset(2)}`
    );
}

// 8. A stray port event after the last note reserves no channels.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    port(m, 1, 480, 1);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "8. the stray port gets no channels, the file is not multi-port",
        parsed.getPortOffset(1) === undefined &&
            !parsed.isMultiPort &&
            synths.every((s) => s.midiChannels.length === 16),
        `offset ${parsed.getPortOffset(1)}, multi-port ${parsed.isMultiPort}`
    );
}

// 9. usedChannels routes like the sequencer: a track starting on a port without notes counts where it plays.
// Testcase: GEOCITIES_MIDI_ARCHIVE/5/5x.MID (starts on port 9, plays on ports 0 to 3)
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("switching", 9);
    port(m, 1, 0, 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    port(m, 1, 480, 1);
    m.noteOn(480, 1, 2, 62, 100);
    m.noteOff(720, 1, 2, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const used = parsed.usedChannels;
    check(
        "9. the used channels are port 0 channel 1 and port 1 channel 3",
        used.size === 2 &&
            used.has(0) &&
            used.has(18) &&
            parsed.getPortOffset(9) === undefined,
        `used ${[...used].join(",")}, port 9 offset ${parsed.getPortOffset(9)}`
    );

    // 10. A copy keeps the routing
    const copy = BasicMIDI.copyFrom(parsed);
    check(
        "10. a copy routes like the original",
        [0, 1, 9].every(
            (p) => copy.getPortOffset(p) === parsed.getPortOffset(p)
        ),
        [0, 1, 9].map((p) => `${p}:${copy.getPortOffset(p)}`).join(" ")
    );
}

// 11. The editor follows the ports too: clearing port B's channel 4 removes the MuseScore-style setup track's
// Program change (port event after it) and port B's notes, port A's channel 4 stays.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("A notes", 0);
    m.programChange(0, 1, 3, 10);
    m.noteOn(0, 1, 3, 60, 100);
    m.noteOff(240, 1, 3, 60);
    m.addTrack("B setup", 1);
    m.programChange(0, 2, 3, 6);
    const setup = m.tracks[2];
    const portIndex = setup.events.findIndex(
        (e) => e.statusByte === MIDIMessageTypes.midiPort
    );
    const portEvent = setup.events[portIndex];
    setup.deleteEvent(portIndex);
    setup.pushEvents(portEvent);
    m.addTrack("B notes", 1);
    m.noteOn(0, 3, 3, 62, 100);
    m.noteOff(240, 3, 3, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.modify({ channels: new Map([[16 + 3, "clear"]]) });
    const voice = (t: number) =>
        parsed.tracks[t].events.filter(
            (e) => e.statusByte >= 0x80 && e.statusByte < 0xf0
        ).length;
    check(
        "11. port B's channel is cleared everywhere, port A's channel stays",
        voice(2) === 0 && voice(3) === 0 && voice(1) === 3,
        `A ${voice(1)}, B setup ${voice(2)}, B notes ${voice(3)}`
    );
}

// 12. A soft loop jump puts the tracks back on the ports they have at the loop start.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("switching", 0);
    // RPG Maker loop start (CC 111 = 0), a soft loop. After the track's port event,
    // So the jump does not replay it
    m.controllerChange(5, 1, 0, 111, 0);
    m.programChange(10, 1, 0, 10);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(500, 1, 0, 60);
    port(m, 1, 960, 1);
    m.programChange(970, 1, 0, 30);
    m.noteOn(980, 1, 0, 62, 100);
    m.noteOff(1440, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.loopCount = 10;
    seq.loadNewSongList([parsed]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    // The file is 1.5 s long, stop half a second into the second pass (before the port switch).
    // The loop jump moves currentTime back, so count the rendered time instead
    for (let i = 0; i < (2 * 44_100) / 128; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    check(
        "12. after the loop jump the program change goes to port 0 again, port 1 keeps its program",
        parsed.loop.type === "soft" &&
            synth.midiChannels[0].patch.program === 10 &&
            synth.midiChannels[16].patch.program === 30,
        `loop ${parsed.loop.type}, port 0 ${synth.midiChannels[0].patch.program}, port 1 ${synth.midiChannels[16].patch.program}`
    );
}

// 13. The used channels survive a metadata-only copy (spessasynth_lib's MIDIData has no timeline).
{
    class MetadataOnly extends BasicMIDI {
        public copyMetadata(mid: BasicMIDI) {
            this.copyMetadataFrom(mid);
        }
    }
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("port 1", 1);
    m.noteOn(0, 1, 2, 60, 100);
    m.noteOff(240, 1, 2, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const copy = new MetadataOnly();
    copy.copyMetadata(parsed);
    const used = copy.usedChannels;
    check(
        "13. the copy reports the used channel without a timeline",
        copy.timeline.length === 0 && used.size === 1 && used.has(2),
        `timeline ${copy.timeline.length}, used ${[...used].join(",")}`
    );
}

// 14. A track whose only notes have velocity 0 does not count as playing:
// The setup track's port still says nothing about routing, its setup reaches the notes.
{
    const m = new MIDIBuilder({ name: "ports", format: 1 });
    m.addTrack("note offs only", 3);
    m.addEvent(240, 1, MIDIMessageTypes.noteOn, [60, 0]);
    m.addTrack("setup", 1);
    m.programChange(0, 2, 0, 40);
    m.addTrack("piano", 0);
    const piano = m.tracks[3];
    piano.deleteEvent(
        piano.events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.midiPort
        )
    );
    m.noteOn(0, 3, 0, 60, 100);
    m.noteOff(240, 3, 0, 60);
    m.flush();
    const { synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        check(
            `14. the setup reaches the notes (${label})`,
            s.midiChannels[0].patch.program === 40,
            `program ${s.midiChannels[0].patch.program}`
        );
    }
}

// 15. Ports map from the set of note ports, never the track order. They keep their device position:
// With port 0 among them ports 0 to 3 are A to D, otherwise ports 1 to 4 are (counted from 1),
// Higher ports follow, and a set with no port up to 4 is packed from A
{
    const offsets = (order: number[]) => {
        const m = new MIDIBuilder({ name: "ports", format: 1 });
        for (const [i, p] of order.entries()) {
            m.addTrack(`port ${p}`, p);
            m.noteOn(0, i + 1, 0, 60, 100);
            m.noteOff(240, i + 1, 0, 60);
        }
        m.flush();
        const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
        return order.map((p) => parsed.getPortOffset(p)).join(",");
    };
    check(
        "15. port 1 before port 0 still gives A and B",
        offsets([1, 0]) === "16,0",
        offsets([1, 0])
    );
    check(
        "15. ports 0 and 2 stay A and C",
        offsets([0, 2]) === "0,32",
        offsets([0, 2])
    );
    check(
        "15. ports 2 and 0 stay C and A",
        offsets([2, 0]) === "32,0",
        offsets([2, 0])
    );
    check(
        "15. ports 1 and 2 (counted from 1) give A and B",
        offsets([1, 2]) === "0,16",
        offsets([1, 2])
    );
    check(
        "15. ports 0 and 15 give A and B",
        offsets([0, 15]) === "0,16",
        offsets([0, 15])
    );
    check(
        "15. ports 9 and 7 give B and A",
        offsets([9, 7]) === "16,0",
        offsets([9, 7])
    );
    check(
        "15. ports 0 and 3 stay A and D",
        offsets([0, 3]) === "0,48",
        offsets([0, 3])
    );
    check(
        "15. a port above D follows D, port 3 stays D",
        offsets([0, 3, 4]) === "0,48,64",
        offsets([0, 3, 4])
    );
    check(
        "15. ports 1 and 3 (counted from 1) stay A and C",
        offsets([1, 3]) === "0,32",
        offsets([1, 3])
    );
    check(
        "15. port 2 alone (counted from 1) is B",
        offsets([2]) === "16",
        offsets([2])
    );
    check(
        "15. a port above port 4 follows the ones counted from 1",
        offsets([1, 5]) === "0,16",
        offsets([1, 5])
    );
}

// 16. The analyzer resolves part channels from the port the message arrives on, like the synth
{
    // GS part 1 (channel 0) volume 100
    const gs = [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x64, 0x32, 0xf7];
    const channelOf = (port: number) => {
        const r = MIDIUtils.analyzeSysEx(gs, port)[0];
        return "channel" in r ? r.channel : undefined;
    };
    check(
        "16. a GS part message from port B reaches channel 16, from a port without channels none",
        channelOf(0) === 0 && channelOf(1) === 16 && channelOf(-1) === -1,
        `${channelOf(0)} ${channelOf(1)} ${channelOf(-1)}`
    );
}

// 17. Seeking sends part SysEx controllers to the part, not to the channel number the part receives.
// Part 16 (channel 15) receives channel 2 and gets its own pan, part 3 (channel 2) another pan.
// Testcase: GEORGY.MID
{
    const gs = (addr: number[], value: number) =>
        MIDIUtils.gs(addr[0], addr[1], addr[2], [value]);
    const m = new MIDIBuilder({ name: "rx seek", format: 1 });
    m.addTrack("notes", 0);
    m.addEvent(
        0,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x1f, 0x02], 0x02)
    );
    m.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x13, 0x1c], 70)
    );
    m.addEvent(
        20,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x1f, 0x1c], 100)
    );
    m.noteOn(30, 1, 2, 60, 100);
    m.noteOff(960, 1, 2, 60);
    m.flush();
    const { synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        const pan = (c: number) => s.midiChannels[c].midiControllers[10] >> 7;
        check(
            `17. a part SysEx pan stays with its part (${label})`,
            pan(15) === 100 && pan(2) === 70,
            `channel 15 ${pan(15)}, channel 2 ${pan(2)}`
        );
    }
}

// 18. Seeking matches playback when the routing or the state changes on the way:
// A controller sent before a part starts receiving its channel doesn't reach that part,
// A reset clears the controllers sent before it, and a part with Rx OFF misses what is sent meanwhile
{
    const gs = (addr: number[], value: number) =>
        MIDIUtils.gs(addr[0], addr[1], addr[2], [value]);
    const m = new MIDIBuilder({ name: "seek state", format: 1 });
    m.addTrack("notes", 0);
    // Part 16 (channel 15) pan before it listens to channel 2: channel 2 pan 30 must not reach it
    m.controllerChange(0, 1, 2, MIDIControllers.pan, 30);
    m.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x1f, 0x02], 0x02)
    );
    // Channel 4 volume 30, then a GS reset clears it, then part 16 listens to channel 2 again (the reset restored Rx)
    m.controllerChange(20, 1, 4, MIDIControllers.mainVolume, 30);
    m.addEvent(
        30,
        1,
        MIDIMessageTypes.systemExclusive,
        [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7]
    );
    m.addEvent(
        40,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x1f, 0x02], 0x02)
    );
    // Part 5 (channel 4) pan 20, Rx OFF, channel 4 pan 100, Rx back on: part 5 keeps 20
    m.addEvent(
        50,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x15, 0x1c], 20)
    );
    m.addEvent(
        60,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x15, 0x02], 0x10)
    );
    m.controllerChange(70, 1, 4, MIDIControllers.pan, 100);
    m.addEvent(
        80,
        1,
        MIDIMessageTypes.systemExclusive,
        gs([0x40, 0x15, 0x02], 0x04)
    );
    m.noteOn(90, 1, 2, 60, 100);
    m.noteOff(960, 1, 2, 60);
    m.flush();
    const { synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        const cc = (c: number, n: number) =>
            s.midiChannels[c].midiControllers[n] >> 7;
        check(
            `18. routing and resets on the way are followed (${label})`,
            cc(15, MIDIControllers.pan) === 64 &&
                cc(4, MIDIControllers.mainVolume) === 100 &&
                cc(4, MIDIControllers.pan) === 20,
            `ch15 pan ${cc(15, MIDIControllers.pan)}, ch4 volume ${cc(4, MIDIControllers.mainVolume)}, ch4 pan ${cc(4, MIDIControllers.pan)}`
        );
    }
}

// 19. A reset message the synth ignores (GS reset with data 01) doesn't make the seek drop the saved controllers
{
    const m = new MIDIBuilder({ name: "ignored reset", format: 1 });
    m.addTrack("notes", 0);
    m.controllerChange(0, 1, 1, MIDIControllers.mainVolume, 30);
    m.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x7f, [0x01])
    );
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(960, 1, 1, 60);
    m.flush();
    const { synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const label = i === 0 ? "playback" : "seek";
        const volume =
            s.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >> 7;
        check(
            `19. an ignored reset keeps the controllers (${label})`,
            volume === 30,
            `volume ${volume}`
        );
    }
}

// 22. After an internal seek, the controller events report the values the synth has (a reset in between changed them),
// And a note held at the seek point isn't struck when playback resumes
{
    const m = new MIDIBuilder({ name: "seek events", format: 1 });
    m.addTrack("notes", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.pan, 0);
    m.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00])
    );
    // A long note held over the seek point
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(1900, 1, 1, 60);
    m.noteOn(1910, 1, 0, 62, 100);
    m.noteOff(1920, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([parsed]);
    seq.pause();
    let pan: number | undefined;
    synth.onEventCall = (e) => {
        if (
            e.type === "controllerChange" &&
            e.data.channel === 0 &&
            e.data.controller === MIDIControllers.pan
        )
            pan = e.data.value;
    };
    seq.currentTime = parsed.midiTicksToSeconds(500);
    // Play strikes the notes the sequencer holds as playing (no sound bank here, so it is checked directly)
    const held = (
        seq as unknown as { playingNotes: Map<number, number>[] }
    ).playingNotes.reduce((n, m) => n + m.size, 0);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 10; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    const struck = held > 0;
    check(
        "22. seek events carry the final values and held notes are not struck again",
        pan === 64 && !struck,
        `pan event ${pan}, note struck ${struck}`
    );
}

// Plays a sequencer with rendering until the song ends or the quanta run out
const playFor = (
    seq: SpessaSynthSequencer,
    synth: SpessaSynthProcessor,
    quanta: number
) => {
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < quanta && !seq.isFinished; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
};

// 23. Playing to the end and seeking to the end (time or ticks) play every event of the last tick and nothing after it.
// The stop's sustain off comes last. 23b. The same when a loop end marker after the last note sets the end
for (const loopEnd of [false, true]) {
    const name = loopEnd ? "23b" : "23";
    const m = new MIDIBuilder({ name: "seek end", format: 1 });
    m.addTrack("notes", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.sustainPedal, 127);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(900, 1, 0, 60);
    m.controllerChange(960, 1, 1, MIDIControllers.mainVolume, 50);
    m.controllerChange(960, 1, 2, MIDIControllers.mainVolume, 60);
    if (loopEnd) {
        m.addEvent(
            1100,
            1,
            MIDIMessageTypes.systemExclusive,
            MIDIUtils.gs(0x40, 0x00, 0x04, [64])
        );
        m.addEvent(
            1200,
            1,
            MIDIMessageTypes.marker,
            Array.from("loopEnd", (c) => c.charCodeAt(0))
        );
    }
    m.addEvent(
        1300,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x04, [20])
    );
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const states = new Array<string>();
    let restarts = false;
    for (const how of ["play", "seek", "ticks"] as const) {
        const synth = new SpessaSynthProcessor(44_100);
        const seq = new SpessaSynthSequencer(synth);
        seq.skipToFirstNoteOn = how !== "play";
        seq.loadNewSongList([parsed]);
        seq.loopCount = 0;
        if (how === "play") {
            seq.play();
            playFor(seq, synth, 2000);
        } else if (how === "seek") seq.currentTime = parsed.duration;
        else
            (seq as unknown as { setTimeTicks(t: number): void }).setTimeTicks(
                parsed.lastVoiceEventTick
            );
        const cc = (c: number, n: number) =>
            synth.midiChannels[c].midiControllers[n] >> 7;
        states.push(
            `${cc(1, 7)} ${cc(2, 7)} ${cc(0, 64)} ${Math.round(synth.midiParameters.volume * 127)}`
        );
        if (how !== "seek") continue;
        // Paused at the end, play starts over
        seq.play();
        restarts = seq.currentTime < parsed.duration / 2;
    }
    const expected = loopEnd ? "50 60 0 64" : "50 60 0 127";
    check(
        `${name}. playing and seeking to the end (time and ticks) play the whole last tick, play restarts`,
        states.every((s) => s === expected) && restarts,
        `${states.join(" | ")}, restarts ${restarts}`
    );
    const ext = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    ext.externalMIDIPlayback = true;
    const sent = new Array<number[]>();
    ext.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data.message);
    };
    ext.loadNewSongList([parsed]);
    ext.loopCount = 0;
    sent.length = 0;
    ext.currentTime = parsed.duration;
    const has = (p: number[]) =>
        sent.some((s) => p.every((b, j) => s[j] === b));
    const sustains = sent.filter((s) => s[0] === 0xb0 && s[1] === 64);
    const lastSustain = sustains[sustains.length - 1];
    check(
        `${name}. external seek to the end: whole last tick sent, nothing after the end, sustain off last`,
        lastSustain?.[2] === 0 &&
            has([0xb1, 7, 50]) &&
            has([0xb2, 7, 60]) &&
            !has([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 20]),
        `last sustain ${lastSustain?.join(" ")}`
    );
}

// 23c. With looping on, the tick after a seek to the end loops like playback, with looping off it ends the song once.
// The tempo change makes the summed seek time come out one float rounding step short of the duration
{
    const m = new MIDIBuilder({
        name: "seek end loop",
        format: 1,
        initialTempo: 113
    });
    m.addTrack("notes", 0);
    for (let i = 0; i < 11; i++) {
        m.noteOn(10 + i * 77, 1, 0, 60, 100);
        m.noteOff(40 + i * 77, 1, 0, 60);
    }
    m.addEvent(500, 0, MIDIMessageTypes.setTempo, [0x07, 0x1a, 0x13]);
    m.noteOn(900, 1, 0, 61, 100);
    m.noteOff(1333, 1, 0, 61);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    for (const loopCount of [Infinity, 0])
        for (const external of [false, true]) {
            const synth = new SpessaSynthProcessor(44_100);
            const seq = new SpessaSynthSequencer(synth);
            seq.externalMIDIPlayback = external;
            const events = new Array<string>();
            seq.onEventCall = (e) => {
                events.push(
                    e.type === "midiMessage"
                        ? e.data.message.slice(0, 3).join(" ")
                        : e.type
                );
            };
            synth.onEventCall = (e) => {
                if (e.type === "noteOff") events.push(`off ${e.data.midiNote}`);
            };
            seq.loadNewSongList([parsed]);
            seq.play();
            seq.loopCount = loopCount;
            seq.currentTime = parsed.duration;
            events.length = 0;
            playFor(seq, synth, 10);
            const ended = events.filter((e) => e === "songEnded").length;
            // The default loop ends at the song end, so its last tick (the note off of 61) plays live before the loop
            const jump = events.indexOf("timeChange");
            const lastTick = events.indexOf(external ? "128 61 64" : "off 61");
            check(
                `23c. loop count ${loopCount}, ${external ? "external" : "internal"}: the next tick ${loopCount ? "plays the last tick and loops" : "ends the song"}`,
                loopCount
                    ? ended === 0 &&
                          lastTick !== -1 &&
                          lastTick < jump &&
                          seq.currentTime < parsed.duration / 2
                    : ended === 1,
                `${events.join(", ")}, time ${seq.currentTime}`
            );
        }
}

// 23d. The loop end is exclusive: nothing at its tick plays before the jump (that tick repeats the loop start).
// The jump's all-off ends the held note on channel 3
{
    const m = new MIDIBuilder({ name: "loop end tick", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOn(20, 1, 3, 64, 100);
    m.noteOff(900, 1, 0, 60);
    m.addEvent(
        960,
        1,
        MIDIMessageTypes.marker,
        Array.from("loopEnd", (c) => c.charCodeAt(0))
    );
    m.controllerChange(960, 1, 1, MIDIControllers.mainVolume, 50);
    m.noteOff(960, 1, 3, 64);
    m.noteOn(960, 1, 2, 67, 100);
    m.noteOn(1000, 1, 0, 62, 100);
    m.noteOff(1100, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const log = new Array<string>();
    seq.onEventCall = (e) => {
        log.push(
            e.type === "midiMessage"
                ? e.data.message.slice(0, 3).join(" ")
                : e.type
        );
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = 1;
    seq.play();
    playFor(seq, synth, 400);
    const jump = log.indexOf("loopCountChange");
    const before = log.slice(0, jump);
    check(
        "23d. nothing at the loop end tick plays before the jump, the all-off ends the held note",
        jump > 0 &&
            before.includes("147 64 100") &&
            !before.includes("177 7 50") &&
            !before.includes("131 64 64") &&
            !before.includes("146 67 100") &&
            !before.includes("144 62 100") &&
            log.slice(jump).includes("179 123 0"),
        before.slice(-4).join(", ")
    );
}

// 23e. A loop end set past the last event loops once its time comes, a loop that starts at or after its end doesn't loop
for (const valid of [true, false]) {
    const m = new MIDIBuilder({ name: "loop past end", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop = valid
        ? { start: 10, end: 960, type: "hard" }
        : { start: 480, end: 100, type: "hard" };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    const events = new Array<string>();
    seq.onEventCall = (e) => {
        events.push(e.type);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = 1;
    seq.play();
    playFor(seq, synth, 2000);
    check(
        `23e. ${valid ? "a loop end past the last event loops" : "a loop starting after its end plays to the end"}`,
        valid
            ? events.includes("loopCountChange")
            : !events.includes("loopCountChange") &&
                  events.includes("songEnded"),
        events.filter((e) => e !== "timeChange").join(", ")
    );
}
// 23f. A seek to the end (or anywhere after the loop end) with an active loop stops before the loop end's tick.
// A fade after the loop end doesn't carry into the loop
for (const target of [
    "end",
    "after the fade",
    "ticks after the fade"
] as const) {
    const m = new MIDIBuilder({ name: "loop before the end", format: 1 });
    m.addTrack("a", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 100);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.controllerChange(720, 1, 0, MIDIControllers.mainVolume, 0);
    m.noteOn(960, 1, 0, 62, 100);
    m.noteOff(1200, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop = { start: 0, end: 480, type: "soft" };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = Infinity;
    seq.play();
    if (target === "ticks after the fade")
        (seq as unknown as { setTimeTicks(t: number): void }).setTimeTicks(800);
    else
        seq.currentTime =
            target === "end" ? parsed.duration : parsed.midiTicksToSeconds(800);
    const volume =
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    check(
        `23f. the seek to ${target} stops at the loop end, the later fade doesn't apply`,
        volume === 100,
        String(volume)
    );
}

// 23g. Paused with looping on, a seek to the end then play gives the same result on both sides of the duration.
// The summed time lands below it with the tempo change and above it in the other shape.
// A loop that ends at the song end restarts the song like a finished one, a loop end marker before the last event loops
for (const [tempo, step, tempoChange, marker] of [
    [113, 77, true, false],
    [60, 63, false, false],
    [60, 63, false, true]
] as const) {
    const m = new MIDIBuilder({
        name: "paused seek end loop",
        format: 1,
        initialTempo: tempo
    });
    m.addTrack("notes", 0);
    for (let i = 0; i < 11; i++) {
        m.noteOn(10 + i * step, 1, 0, 60, 100);
        m.noteOff(40 + i * step, 1, 0, 60);
    }
    if (tempoChange) {
        m.addEvent(500, 0, MIDIMessageTypes.setTempo, [0x07, 0x1a, 0x13]);
        m.noteOn(900, 1, 0, 61, 100);
        m.noteOff(1333, 1, 0, 61);
    }
    if (marker)
        m.addEvent(
            10 + 8 * step,
            1,
            MIDIMessageTypes.marker,
            Array.from("loopEnd", (c) => c.charCodeAt(0))
        );
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    const counts = new Array<number>();
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") counts.push(e.data.newCount);
    };
    seq.loadNewSongList([parsed]);
    seq.loopCount = 2;
    seq.currentTime = parsed.duration;
    seq.play();
    playFor(seq, synth, 10);
    check(
        `23g. tempo ${tempo}${marker ? " with a loop end marker" : ""}, play after a paused seek to the end ${marker ? "loops" : "restarts"}`,
        counts.join(",") === (marker ? "1" : "") &&
            seq.currentTime < parsed.duration / 2,
        `loop counts ${counts.join(",")}, time ${seq.currentTime}`
    );
}

// 23g2. A song that finished with looping off restarts from the beginning when looping is turned on before play
{
    const m = new MIDIBuilder({ name: "finished then loop", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.addEvent(
        480,
        1,
        MIDIMessageTypes.marker,
        Array.from("loopStart", (c) => c.charCodeAt(0))
    );
    m.noteOn(480, 1, 0, 62, 100);
    m.noteOff(960, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    const counts = new Array<number>();
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") counts.push(e.data.newCount);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    playFor(seq, synth, 2000);
    const ended = seq.isFinished;
    seq.loopCount = 1;
    seq.play();
    playFor(seq, synth, 2);
    check(
        "23g2. a finished song restarts from the beginning after looping is turned on",
        ended &&
            counts.length === 0 &&
            seq.currentTime < parsed.midiTicksToSeconds(480),
        `ended ${ended}, loop counts ${counts.join(",")}, time ${seq.currentTime}`
    );
}

// 23h. A callback that switches songs, or pauses, in the middle of a tick: nothing more of the old song plays in that tick.
// The new song keeps its own timing
for (const action of ["switch", "pause", "seek"] as const) {
    const song = (name: string, volume: number, marker: boolean) => {
        const m = new MIDIBuilder({ name, format: 1 });
        m.addTrack("notes", 0);
        m.noteOn(0, 1, 0, 60, 100);
        if (marker)
            m.addEvent(
                100,
                1,
                MIDIMessageTypes.marker,
                Array.from(action, (c) => c.charCodeAt(0))
            );
        m.controllerChange(
            action === "seek" ? 960 : 101,
            1,
            0,
            MIDIControllers.mainVolume,
            volume
        );
        m.noteOff(4000, 1, 0, 60);
        m.flush();
        return BasicMIDI.fromArrayBuffer(m.writeMIDI());
    };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.preload = false;
    let seeked = false;
    seq.onEventCall = (e) => {
        if (e.type !== "metaEvent" || e.data.event.statusByte !== 0x06) return;
        if (action === "switch") seq.songIndex = 1;
        else if (action === "pause") seq.pause();
        else if (!seeked) {
            // Lands on the same event index (the volume at 960 is next either way)
            seeked = true;
            seq.currentTime = seq.midiData!.midiTicksToSeconds(200);
        }
    };
    seq.loadNewSongList([song("a", 20, true), song("b", 90, false)]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const volume = () =>
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    if (action === "seek") {
        // The volume at tick 960 (1 s) must come at its own time after the seek to tick 200
        const before = new Array<number>();
        for (let i = 0; i < 1000 && volume() === 100; i++) {
            seq.processTick();
            synth.process(l, r, 0, 128);
            before.push(seq.currentTime);
        }
        const at = before[before.length - 1];
        check(
            "23h. a seek in a callback that lands on the same event keeps the timing",
            volume() === 20 && Math.abs(at - 1) < 0.01,
            `volume ${volume()} at ${at}`
        );
        continue;
    }
    // One long tick: the marker and the volume after it are both due
    for (let i = 0; i < 100; i++) synth.process(l, r, 0, 128);
    seq.processTick();
    const afterTick = volume();
    if (action === "pause") {
        check(
            "23h. a pause in a callback stops the rest of the tick",
            afterTick === 100,
            String(afterTick)
        );
        continue;
    }
    // Song b's volume comes at tick 101 (0.105 s)
    playFor(seq, synth, 20);
    const early = volume();
    playFor(seq, synth, 40);
    const late = volume();
    check(
        "23h. a song switch in a callback stops the old song's tick, the new song keeps its timing",
        afterTick === 100 && early === 100 && late === 90,
        `after the tick ${afterTick}, at 0.06 s ${early}, at 0.17 s ${late}`
    );
}

// 23i. Turning the loop off while waiting at a loop end with no event on its tick keeps the later events on time.
// A seek past an active loop end reports the loop end's time
{
    const m = new MIDIBuilder({ name: "loop off", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.controllerChange(960, 1, 0, MIDIControllers.mainVolume, 10);
    m.noteOn(1440, 1, 0, 60, 100);
    m.noteOff(1920, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop = { start: 0, end: 500, type: "soft" };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = Infinity;
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    // Past tick 480 (0.5 s), before the loop end (0.52 s)
    while (seq.currentTime < 0.505) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    seq.loopCount = 0;
    const volume = () =>
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    let at = 0;
    while (volume() === 100 && seq.currentTime < 2) {
        seq.processTick();
        synth.process(l, r, 0, 128);
        at = seq.currentTime;
    }
    check(
        "23i. the volume at tick 960 comes at 1 s after the loop is turned off",
        Math.abs(at - 1) < 0.01,
        `at ${at}`
    );
    const times = new Array<number>();
    const seek = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    seek.onEventCall = (e) => {
        if (e.type === "timeChange") times.push(e.data.newTime);
    };
    seek.loadNewSongList([parsed]);
    seek.loopCount = Infinity;
    times.length = 0;
    (seek as unknown as { setTimeTicks(t: number): void }).setTimeTicks(800);
    const tickTime = times[0];
    times.length = 0;
    seek.currentTime = parsed.midiTicksToSeconds(800);
    const loopEnd = parsed.midiTicksToSeconds(500);
    check(
        "23i. a seek past an active loop end reports the loop end's time",
        tickTime === loopEnd &&
            times[0] === loopEnd &&
            seek.currentTime === loopEnd,
        `ticks seek ${tickTime}, time seek ${times[0]}, current ${seek.currentTime}, loop end ${loopEnd}`
    );
}

// 23h2. A callback that seeks back to the start: the rest of that tick doesn't replay the song at once
{
    const m = new MIDIBuilder({ name: "seek back", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.controllerChange(50, 1, 0, MIDIControllers.mainVolume, 40);
    m.addEvent(
        100,
        1,
        MIDIMessageTypes.marker,
        Array.from("back", (c) => c.charCodeAt(0))
    );
    m.noteOff(4000, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    let seeked = false;
    seq.onEventCall = (e) => {
        if (
            seeked ||
            e.type !== "metaEvent" ||
            e.data.event.statusByte !== 0x06
        )
            return;
        seeked = true;
        seq.currentTime = 0;
    };
    seq.loadNewSongList([parsed]);
    seq.play();
    // One long tick: the volume and the marker are both due
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 100; i++) synth.process(l, r, 0, 128);
    seq.processTick();
    // The seek reset the volume, the volume at tick 50 comes again only at its own time
    const volume =
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    check(
        "23h2. a seek back from a callback waits for the next tick",
        seeked && volume === 100,
        `seeked ${seeked}, volume ${volume}`
    );
}

// 23j. A pause from an event callback, then play: the next event still comes at its own time
{
    const m = new MIDIBuilder({ name: "pause in callback", format: 1 });
    m.addTrack("notes", 0);
    m.addEvent(
        0,
        1,
        MIDIMessageTypes.marker,
        Array.from("pause", (c) => c.charCodeAt(0))
    );
    m.noteOn(0, 1, 0, 60, 100);
    m.controllerChange(480, 1, 0, MIDIControllers.mainVolume, 30);
    m.noteOff(960, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    let paused = false;
    seq.onEventCall = (e) => {
        if (
            paused ||
            e.type !== "metaEvent" ||
            e.data.event.statusByte !== 0x06
        )
            return;
        paused = true;
        seq.pause();
    };
    seq.loadNewSongList([parsed]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 20; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    seq.play();
    const volume = () =>
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    let at = 0;
    while (volume() !== 30 && seq.currentTime < 2) {
        seq.processTick();
        synth.process(l, r, 0, 128);
        at = seq.currentTime;
    }
    check(
        "23j. after a pause from a callback, the volume at tick 480 comes at 0.5 s",
        paused && Math.abs(at - 0.5) < 0.01,
        `paused ${paused}, at ${at}`
    );
}

// 23k. With looping on, a seek to the end never applies the loop end tick.
// That also holds when the summed event times come out a tiny bit short of the loop end's time (the shape of 23c)
{
    const m = new MIDIBuilder({
        name: "seek short of the loop end",
        format: 1,
        initialTempo: 113
    });
    m.addTrack("notes", 0);
    for (let i = 0; i < 11; i++) {
        m.noteOn(10 + i * 77, 1, 0, 60, 100);
        m.noteOff(40 + i * 77, 1, 0, 60);
    }
    m.addEvent(500, 0, MIDIMessageTypes.setTempo, [0x07, 0x1a, 0x13]);
    m.noteOn(900, 1, 0, 61, 100);
    m.controllerChange(1333, 1, 1, MIDIControllers.mainVolume, 7);
    m.noteOff(1333, 1, 0, 61);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([parsed]);
    seq.loopCount = Infinity;
    seq.play();
    seq.currentTime = parsed.duration;
    const volume =
        synth.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >> 7;
    check(
        "23k. the seek stops before the loop end tick",
        volume === 100,
        String(volume)
    );
}

// 23l. A soft loop whose start has no event: the loop's events keep their times after the jump
{
    const m = new MIDIBuilder({ name: "soft loop gap", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.controllerChange(300, 1, 0, MIDIControllers.mainVolume, 90);
    m.controllerChange(720, 1, 0, MIDIControllers.mainVolume, 30);
    m.noteOff(1200, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop = { start: 240, end: 960, type: "soft" };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    let jumped = false;
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") jumped = true;
    };
    seq.loadNewSongList([parsed]);
    seq.loopCount = 1;
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const volume = () =>
        synth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >> 7;
    while (!jumped && seq.currentTime < 2) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    // The jump lands at tick 240 (0.25 s), the volume at tick 300 comes at 0.3125 s
    let at = 0;
    while (volume() !== 90 && seq.currentTime < 2) {
        seq.processTick();
        synth.process(l, r, 0, 128);
        at = seq.currentTime;
    }
    check(
        "23l. after a soft loop jump to a tick with no event, the next event comes at its own time",
        jumped && Math.abs(at - 0.3125) < 0.01,
        `jumped ${jumped}, at ${at}`
    );
}

// 23e2. A loop end past the last event: pausing after the last event and playing continues to the loop.
// A seek past the last event stays there
{
    const m = new MIDIBuilder({ name: "late loop end", format: 1 });
    m.addTrack("notes", 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop = { start: 10, end: 960, type: "hard" };
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    const counts = new Array<number>();
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") counts.push(e.data.newCount);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = 2;
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    while (seq.currentTime < 0.7) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    seq.pause();
    seq.play();
    const resumed = seq.currentTime;
    playFor(seq, synth, 200);
    const afterLast = parsed.midiTicksToSeconds(720);
    seq.currentTime = afterLast;
    check(
        "23e2. pausing after the last event resumes there and loops, a seek past the last event stays",
        resumed >= 0.7 &&
            counts[0] === 1 &&
            Math.abs(seq.currentTime - afterLast) < 0.01,
        `resumed at ${resumed}, loop counts ${counts.join(",")}, after the seek ${seq.currentTime}`
    );
}

// 23l2. After a soft loop jump, the notes whose note offs sit on the skipped loop end tick aren't held.
// Pause and play don't strike them again
{
    const m = new MIDIBuilder({ name: "soft loop held", format: 1 });
    m.addTrack("notes", 0);
    m.addEvent(
        0,
        1,
        MIDIMessageTypes.marker,
        Array.from("loopStart", (c) => c.charCodeAt(0))
    );
    m.noteOn(0, 1, 0, 64, 100);
    m.addEvent(
        960,
        1,
        MIDIMessageTypes.marker,
        Array.from("loopEnd", (c) => c.charCodeAt(0))
    );
    m.noteOff(960, 1, 0, 64);
    m.noteOn(1000, 1, 0, 62, 100);
    m.noteOff(1100, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.loop.type = "soft";
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    let jumped = false;
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") jumped = true;
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.loopCount = 2;
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    while (!jumped && seq.currentTime < 3) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    // Play strikes the notes the sequencer holds as playing (no sound bank here, so it is checked directly)
    const held = (
        seq as unknown as { playingNotes: Map<number, number>[] }
    ).playingNotes.reduce((n, notes) => n + notes.size, 0);
    check(
        "23l2. after a soft loop jump no stale notes are held for play to strike",
        jumped && held === 0,
        `jumped ${jumped}, held ${held}`
    );
}

// 23m. Editing the playing song: playback follows the new timeline and doesn't read past its end
{
    const m = new MIDIBuilder({ name: "edited", format: 1 });
    m.addTrack("notes", 0);
    for (let i = 0; i < 8; i++) {
        m.noteOn(i * 480, 1, 0, 60, 100);
        m.noteOff(i * 480 + 240, 1, 0, 60);
    }
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    let ended = false;
    seq.onEventCall = (e) => {
        if (e.type === "songEnded") ended = true;
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    while (seq.currentTime < 1.2) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    // Keep only the first two notes (up to tick 720) and the end of track
    const track = parsed.tracks[1];
    while (
        track.events.length > 1 &&
        track.events[track.events.length - 2].ticks > 720
    )
        track.deleteEvent(track.events.length - 2);
    parsed.flush();
    let error = "";
    try {
        playFor(seq, synth, 2000);
    } catch (error_) {
        error = String(error_);
    }
    check(
        "23m. after an edit that shortens the playing song, playback ends without errors",
        error === "" && ended,
        `${error}, ended ${ended}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
