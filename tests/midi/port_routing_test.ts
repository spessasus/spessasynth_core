// Assertion tests for MIDI port routing in BasicMIDI and the sequencer (playback and seeking).
// Usage: npx tsx tests/midi/port_routing_test.ts
import {
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessage,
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
                part: 10,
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
                part: 10,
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
        "2. silent ports keep their position, port 12's empty group goes after group 0, only 16 channels",
        parsed.getPortOffset(0) === 0 &&
            parsed.getPortOffset(1) === 16 &&
            parsed.getPortOffset(12) === 64 &&
            parsed.midiChannelCount === 16,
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
                part: 10,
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
        "7. the track without a port uses port 1, port 0 keeps its position",
        parsed.tracks[3].port === 1 &&
            parsed.getPortOffset(0) === 0 &&
            parsed.getPortOffset(1) === 16 &&
            parsed.midiChannelCount === 48,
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
        parsed.getPortOffset(1) === 16 &&
            parsed.midiChannelCount === 16 &&
            !parsed.isMultiPort &&
            synths.every((s) => s.midiChannels.length === 16),
        `offset ${parsed.getPortOffset(1)}, multi-port ${parsed.isMultiPort}`
    );
}

// 9. usedParts routes like the sequencer: a track starting on a port without notes counts where it plays.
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
    const used = parsed.usedParts;
    check(
        "9. the used channels are port 0 channel 1 and port 1 channel 3",
        used.size === 2 &&
            used.has(0) &&
            used.has(18) &&
            parsed.getPortOffset(9) === 80,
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
    parsed.modify([
        { ticks: 0, change: { channels: new Map([[16 + 3, "clear"]]) } }
    ]);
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

// 11b. Port wraps the editor writes on a track without a port event keep the track's start port: the conductor
// Track's block A setup still reaches port A after the random pan locks of parts 32 and 33 (port C, listening to
// Port A through RX PORT) come back right after the conductor's pans, wrapped for port C
{
    const m = new MIDIBuilder({ name: "wraps", format: 1 });
    const conductor = m.tracks[0];
    conductor.deleteEvent(
        conductor.events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.midiPort
        )
    );
    conductor.pushEvents(MIDIUtils.reset(0, "gs"));
    for (const part of [32, 33])
        conductor.pushEvents(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    part,
                    parameter: "rxPort",
                    value: 0
                },
                { ticks: 0, port: 0, preferredSystem: "gs" }
            )
        );
    m.addEvent(
        5,
        0,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x11, 0x00, [8, 5])
    );
    // The builder keeps voice messages off the conductor track, the file format allows them
    conductor.pushEvents(
        MIDIMessage.controllerChange(600, 0, MIDIControllers.pan, 30),
        MIDIMessage.controllerChange(700, 1, MIDIControllers.pan, 40)
    );
    for (const p of [0, 2]) {
        m.addTrack(`port ${p}`, p);
        const track = m.tracks.length - 1;
        m.noteOn(480, track, 0, 60, 100);
        m.noteOn(480, track, 1, 60, 100);
        m.noteOff(720, track, 0, 60);
        m.noteOff(720, track, 1, 60);
    }
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const randomPan = { midiParams: { randomPan: true } };
    parsed.modify([
        {
            ticks: 0,
            change: {
                channels: new Map([
                    [32, randomPan],
                    [33, randomPan]
                ])
            }
        }
    ]);
    const ports = parsed.tracks[0].events
        .filter((e) => e.statusByte === MIDIMessageTypes.midiPort)
        .map((e) => `${e.ticks}:${e.data[0]}`)
        .join(" ");
    check(
        "11b. port wraps on the conductor track keep it on port A",
        parsed.tracks[0].port === 0 &&
            ports.includes("600:2") &&
            ports.includes("700:2"),
        `port ${parsed.tracks[0].port}, port events ${ports}`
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
// Port 1 is device port B, so channel 3 there is channel 18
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
    const used = copy.usedParts;
    check(
        "13. the copy reports the used channel without a timeline",
        copy.timeline.length === 0 && used.size === 1 && used.has(18),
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

// 15. Ports are device ports, whole empty groups of 4 are packed away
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
        "15. ports 1 and 2 stay B and C",
        offsets([1, 2]) === "16,32",
        offsets([1, 2])
    );
    check(
        "15. port 15 keeps position D in the second group",
        offsets([0, 15]) === "0,112",
        offsets([0, 15])
    );
    check(
        "15. group 1 (port 7) comes before group 2 (port 9), positions stay",
        offsets([9, 7]) === "80,48",
        offsets([9, 7])
    );
    check(
        "15. ports 0 and 3 stay A and D",
        offsets([0, 3]) === "0,48",
        offsets([0, 3])
    );
    check(
        "15. port 4 starts the second group",
        offsets([0, 3, 4]) === "0,48,64",
        offsets([0, 3, 4])
    );
    check(
        "15. ports 1 and 3 stay B and D",
        offsets([1, 3]) === "16,48",
        offsets([1, 3])
    );
    check("15. port 2 alone stays C", offsets([2]) === "32", offsets([2]));
    check(
        "15. port 5 is the second group's B",
        offsets([1, 5]) === "16,80",
        offsets([1, 5])
    );
}

// 16. The analyzer resolves part channels from the port the message arrives on, like the synth
{
    // GS part 1 (channel 0) volume 100
    const gs = [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x64, 0x32, 0xf7];
    const channelOf = (port: number) => {
        const r = MIDIUtils.analyzeSysEx(gs, port)[0];
        return "part" in r ? r.part : undefined;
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

// 22. After an internal seek, the events end like playback's: a value set before a reset comes before the reset's
// Event, so a listener that follows them in order ends with the reset's value like the synth.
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
    // The event order: the index of the last pan event and of the last reset event
    let count = 0;
    let lastPan = -1;
    let lastReset = -1;
    synth.onEventCall = (e) => {
        count++;
        if (e.type === "reset") lastReset = count;
        if (
            e.type === "controllerChange" &&
            e.data.channel === 0 &&
            e.data.controller === MIDIControllers.pan
        )
            lastPan = count;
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
        "22. seek events end like playback (a value before a reset comes before it) and held notes are not struck again",
        lastReset > lastPan &&
            synth.midiChannels[0].midiControllers[MIDIControllers.pan] >> 7 ===
                64 &&
            !struck,
        `last pan event ${lastPan}, last reset event ${lastReset}, synth pan ${synth.midiChannels[0].midiControllers[MIDIControllers.pan] >> 7}, note struck ${struck}`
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

// The used channels in order
const sortedChannels = (midi: BasicMIDI) => {
    const channels = [...midi.usedParts];
    channels.sort((a, b) => a - b);
    return channels.join(",");
};

// 30. Port-less tracks follow port names when every one with messages has one, else the lowest note port.
// A port event above 127 is ignored. Without a note on a named port everything shares channels 0-15.
// A silent port gets channels when XG Rx makes one of its parts receive a played channel
{
    const parse = (m: MIDIBuilder) => {
        m.flush();
        return BasicMIDI.fromArrayBuffer(m.writeMIDI());
    };
    const dropPort = (m: MIDIBuilder, track: number) => {
        const t = m.tracks[track];
        t.deleteEvent(
            t.events.findIndex(
                (e) => e.statusByte === MIDIMessageTypes.midiPort
            )
        );
    };
    const layout = (lastName: string) => {
        const m = new MIDIBuilder({ name: "names", format: 1 });
        m.addTrack("A01", 0);
        m.noteOn(0, 1, 0, 60, 100);
        m.noteOff(240, 1, 0, 60);
        m.addTrack("A02", 0);
        m.noteOn(0, 2, 1, 60, 100);
        m.noteOff(240, 2, 1, 60);
        m.addTrack("B01", 1);
        m.noteOn(0, 3, 0, 60, 100);
        m.noteOff(240, 3, 0, 60);
        m.addTrack(lastName, 1);
        m.noteOn(0, 4, 1, 60, 100);
        m.noteOff(240, 4, 1, 60);
        for (const t of [1, 2, 4]) dropPort(m, t);
        return parse(m);
    };
    const named = layout("B02");
    const unnamed = layout("Lead");
    // An unnamed port-less track without notes doesn't stop the names (KR.Palto47 puts the XG setup there)
    const withSetup = (() => {
        const m = new MIDIBuilder({ name: "names and setup", format: 1 });
        m.addTrack("XG SysEx", 0);
        dropPort(m, 1);
        m.addEvent(
            0,
            1,
            MIDIMessageTypes.systemExclusive,
            MIDIUtils.xg(0x08, 0, 0x07, [0x00])
        );
        m.addTrack("A01", 0);
        dropPort(m, 2);
        m.noteOn(0, 2, 0, 60, 100);
        m.noteOff(240, 2, 0, 60);
        m.addTrack("B01", 0);
        dropPort(m, 3);
        m.noteOn(0, 3, 0, 60, 100);
        m.noteOff(240, 3, 0, 60);
        return parse(m);
    })();
    check(
        "30. port names place the port-less tracks",
        sortedChannels(named) === "0,1,16,17",
        [...named.usedParts].join(",")
    );
    check(
        "30. one unnamed port-less track: all of them use the lowest note port",
        sortedChannels(unnamed) === "16,17",
        [...unnamed.usedParts].join(",")
    );
    check(
        "30. an unnamed port-less track without notes doesn't stop the names",
        sortedChannels(withSetup) === "0,16" && withSetup.tracks[1].port === 0,
        [...withSetup.usedParts].join(",")
    );

    // A format 0 file sends its setup, then port 1 and port 0 at the same tick: the setup reaches the notes.
    // Testcase: poly1079.mid
    // The format 0 builder makes track 0 with a port 0 event, which is dropped here
    const startPort = new MIDIBuilder({ name: "start port", format: 0 });
    dropPort(startPort, 0);
    startPort.programChange(0, 0, 0, 40);
    port(startPort, 0, 0, 1);
    port(startPort, 0, 0, 0);
    startPort.noteOn(0, 0, 0, 60, 100);
    startPort.noteOff(240, 0, 0, 60);
    startPort.flush();
    const { parsed: startParsed, synths: startSynths } = run(startPort);
    check(
        "30. a track starts on the last port event at its first one's tick",
        startParsed.tracks[0].port === 0
    );
    for (const [i, s] of startSynths.entries())
        check(
            `30. the setup before the port events reaches the notes (${i === 0 ? "playback" : "seek"})`,
            s.midiChannels[0].patch.program === 40
        );

    const high = new MIDIBuilder({ name: "port 200", format: 1 });
    high.addTrack("A", 0);
    high.noteOn(0, 1, 0, 60, 100);
    high.noteOff(240, 1, 0, 60);
    high.addTrack("x", 0);
    high.tracks[2].events.find(
        (e) => e.statusByte === MIDIMessageTypes.midiPort
    )!.data[0] = 200;
    high.noteOn(0, 2, 3, 60, 100);
    high.noteOff(240, 2, 3, 60);
    const highParsed = parse(high);
    check(
        "30. a port event above 127 is ignored",
        highParsed.midiChannelCount === 16 &&
            highParsed.usedParts.has(3) &&
            highParsed.getPortOffset(200) === undefined
    );

    const collapse = new MIDIBuilder({ name: "collapse", format: 1 });
    collapse.addTrack("notes", 0);
    dropPort(collapse, 1);
    collapse.noteOn(0, 1, 0, 60, 100);
    collapse.noteOff(240, 1, 0, 60);
    collapse.addTrack("setup", 1);
    collapse.programChange(0, 2, 0, 30);
    const collapsed = parse(collapse);
    check(
        "30. without a note on a named port every port shares channels 0-15",
        collapsed.getPortOffset(1) === 0 && collapsed.midiChannelCount === 16
    );

    const rx = new MIDIBuilder({ name: "xg rx layer", format: 1 });
    rx.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    rx.addTrack("A", 0);
    // Part 16 (port B, silent) receives port A channel 1
    rx.addEvent(
        0,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x08, 16, 0x04, [0x00])
    );
    rx.programChange(10, 1, 0, 33);
    rx.noteOn(20, 1, 0, 60, 100);
    rx.noteOff(240, 1, 0, 60);
    rx.flush();
    const { parsed: rxParsed, synths } = run(rx);
    check(
        "30. XG Rx makes the silent port B need channels, the layered part plays",
        rxParsed.midiChannelCount === 32 && rxParsed.usedParts.has(16),
        `${rxParsed.midiChannelCount} ${sortedChannels(rxParsed)}`
    );
    for (const [i, s] of synths.entries())
        check(
            `30. the layered part plays the program (${i === 0 ? "playback" : "seek"})`,
            s.midiChannels.length === 32 &&
                s.midiChannels[16].midiParameters.rxChannel === 0 &&
                s.midiChannels[16].patch.program === 33,
            `channels ${s.midiChannels.length}`
        );
}
// 32. Yamaha's port event (FF 7F 04 43 00 01 pp, written by XGworks) works like FF 21.
// FF means no port. In a track the later port event wins, whichever kind it is.
// Testcase: R-loveLM.mid (the MU2000 Light Mix demo, it has no FF 21 and no port names)
{
    const m = new MIDIBuilder({ name: "yamaha ports", format: 1 });
    const yamahaPort = (track: number, port: number) =>
        m.addEvent(0, track, MIDIMessageTypes.sequenceSpecific, [
            0x43,
            0x00,
            0x01,
            port
        ]);
    const dropPort = (track: number) => {
        const t = m.tracks[track];
        t.deleteEvent(
            t.events.findIndex(
                (e) => e.statusByte === MIDIMessageTypes.midiPort
            )
        );
    };
    for (const p of [0, 1, 2]) {
        m.addTrack(`part ${p}`, 0);
        dropPort(p + 1);
        yamahaPort(p + 1, p);
        m.noteOn(0, p + 1, 0, 60, 100);
        m.noteOff(240, p + 1, 0, 60);
    }
    m.addTrack("unset", 0);
    dropPort(4);
    yamahaPort(4, 0xff);
    m.noteOn(0, 4, 5, 60, 100);
    m.noteOff(240, 4, 5, 60);
    // FF 21 01 first, then Yamaha's port C
    m.addTrack("switch", 1);
    yamahaPort(5, 2);
    m.programChange(0, 5, 7, 40);
    m.noteOn(0, 5, 7, 60, 100);
    m.noteOff(240, 5, 7, 60);
    // A Yamaha event with 5 data bytes is not a port event, a mid-track value above 127 keeps the port
    m.addTrack("not a port event", 1);
    m.addEvent(
        0,
        6,
        MIDIMessageTypes.sequenceSpecific,
        [0x43, 0x00, 0x01, 0x02, 0x00]
    );
    m.noteOn(0, 6, 8, 60, 100);
    port(m, 6, 120, 200);
    m.noteOn(240, 6, 8, 62, 100);
    m.noteOff(480, 6, 8, 60);
    m.noteOff(480, 6, 8, 62);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "32. Yamaha port events place the tracks",
        parsed.getPortOffset(1) === 16 &&
            parsed.getPortOffset(2) === 32 &&
            parsed.midiChannelCount === 48,
        `${parsed.getPortOffset(1)} ${parsed.getPortOffset(2)} ${parsed.midiChannelCount}`
    );
    check(
        "32. FF is no port and the later port event in a track wins",
        parsed.usedParts.has(5) &&
            parsed.usedParts.has(39) &&
            !parsed.usedParts.has(23),
        [...parsed.usedParts].join(",")
    );
    check(
        "32. a 5-byte Yamaha event is no port event, a later value above 127 keeps the port",
        parsed.tracks[6].port === 1 &&
            parsed.usedParts.has(24) &&
            !parsed.usedParts.has(40) &&
            !parsed.usedParts.has(8),
        [...parsed.usedParts].join(",")
    );
    for (const [i, s] of synths.entries())
        check(
            `32. the sequencer follows Yamaha's port event (${i === 0 ? "playback" : "seek"})`,
            s.midiChannels[39].patch.program === 40 &&
                s.midiChannels[23].patch.program === 0
        );
}
// 31. External playback decides with the song's own channel count: after a two-port song, a one-port song
// Doesn't send its silent port B part messages and voice messages
{
    const twoPorts = new MIDIBuilder({ name: "two ports", format: 1 });
    for (const p of [0, 1]) {
        twoPorts.addTrack(`port ${p}`, p);
        twoPorts.noteOn(0, p + 1, 0, 60, 100);
        twoPorts.noteOff(240, p + 1, 0, 60);
    }
    twoPorts.flush();
    const onePort = new MIDIBuilder({ name: "one port", format: 1 });
    onePort.addTrack("A", 0);
    onePort.noteOn(0, 1, 0, 60, 100);
    onePort.noteOff(480, 1, 0, 60);
    onePort.addTrack("B setup", 1);
    // A global message on the silent port goes out on the played port A (Testcase: 43551.KYC.mid)
    onePort.tracks[2].pushEvents(MIDIUtils.reset(0, "gs"));
    onePort.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x11, 0x19, [0])
    );
    onePort.programChange(0, 2, 0, 12);
    onePort.flush();
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage")
            sent.push({ message: e.data.message, port: e.data.port });
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([
        BasicMIDI.fromArrayBuffer(twoPorts.writeMIDI()),
        BasicMIDI.fromArrayBuffer(onePort.writeMIDI())
    ]);
    seq.play();
    playFor(seq, synth, 400);
    seq.songIndex = 1;
    sent.length = 0;
    seq.play();
    playFor(seq, synth, 400);
    // The song change's own all-off messages may use port 1, so only the file's two messages are checked
    const fromB = sent.filter(
        (s) =>
            s.port === 1 &&
            (s.message[0] === 0xc0 ||
                (s.message[0] === 0xf0 && s.message[1] === 0x41))
    );
    const gsReset = (s: { message: number[] }) =>
        s.message[0] === 0xf0 &&
        s.message[5] === 0x40 &&
        s.message[6] === 0x00 &&
        s.message[7] === 0x7f;
    check(
        "31. song 2 doesn't send port B's part SysEx or program change, its GS reset goes out on port A",
        fromB.length === 0 &&
            sent.some((s) => s.message[0] === 0x90) &&
            sent.some((s) => s.port === 0 && gsReset(s)),
        fromB.map((s) => s.message.join(" ")).join(" | ")
    );
    // The external seek decides with the same count, not with the 32 channels the first song left
    sent.length = 0;
    seq.currentTime = 0.1;
    const seekFromB = sent.filter(
        (s) =>
            s.port === 1 &&
            (s.message[0] === 0xc0 ||
                (s.message[0] === 0xb0 && s.message[1] === 7) ||
                (s.message[0] === 0xf0 && s.message[1] === 0x41))
    );
    check(
        "31. the external seek doesn't send port B's part values either",
        seekFromB.length === 0,
        seekFromB.map((s) => s.message.join(" ")).join(" | ")
    );
}

// 31b. A silent port's SysEx whose meaning depends on the port keeps it: an unrecognized SysEx,
// An XG part and an XG variation part
{
    const m = new MIDIBuilder({ name: "send ports", format: 1 });
    for (const p of [0, 2]) {
        m.addTrack(`port ${p}`, p);
        m.noteOn(0, m.tracks.length - 1, 0, 60, 100);
        m.noteOff(240, m.tracks.length - 1, 0, 60);
    }
    m.addTrack("B setup", 1);
    m.addEvent(
        0,
        3,
        MIDIMessageTypes.systemExclusive,
        [0x7d, 0x01, 0x02, 0xf7]
    );
    // XG Multi Part program change for part 1
    m.addEvent(
        0,
        3,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x08, 0x00, 0x03, [0x05])
    );
    m.addTrack("E setup", 4);
    m.addEvent(
        0,
        4,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x02, 0x01, 0x5b, [0x00])
    );
    m.flush();
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage")
            sent.push({ message: e.data.message, port: e.data.port });
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([BasicMIDI.fromArrayBuffer(m.writeMIDI())]);
    seq.play();
    playFor(seq, synth, 20);
    const unknown = sent.find(
        (s) => s.message[0] === 0xf0 && s.message[1] === 0x7d
    );
    const variation = sent.find(
        (s) =>
            s.message[0] === 0xf0 &&
            s.message[1] === 0x43 &&
            s.message[6] === 0x5b
    );
    const xgPart = sent.find(
        (s) =>
            s.message[0] === 0xf0 &&
            s.message[1] === 0x43 &&
            s.message[4] === 0x08 &&
            s.message[6] === 0x03
    );
    check(
        "31b. an unrecognized SysEx, an XG part and an XG variation part keep the silent port",
        unknown?.port === 1 && xgPart?.port === 1 && variation?.port === 4,
        `unknown on ${unknown?.port}, XG part on ${xgPart?.port}, variation on ${variation?.port}`
    );
}

// 31c. Editing the loaded song in place: after notes are added on port B and the song is flushed,
// The next seek sees port B playing, so its global SysEx stays on port B
{
    const m = new MIDIBuilder({ name: "edited ports", format: 1 });
    m.addTrack("A", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.addTrack("B", 1);
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x04, [100])
    );
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage")
            sent.push({ message: e.data.message, port: e.data.port });
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    // Notes on port B, then the flush
    parsed.tracks[2].pushEvents(
        new MIDIMessage(0, 0x90, new Uint8Array([60, 100])),
        new MIDIMessage(480, 0x80, new Uint8Array([60, 64]))
    );
    parsed.flush();
    sent.length = 0;
    seq.currentTime = 0;
    seq.play();
    playFor(seq, synth, 20);
    const volume = sent.find(
        (s) =>
            s.message[0] === 0xf0 &&
            s.message[6] === 0x00 &&
            s.message[7] === 0x04
    );
    check(
        "31c. after an in-place edit, port B's SysEx stays on the now played port B",
        parsed.usedParts.has(16) && volume?.port === 1,
        `used ${[...parsed.usedParts].join(",")}, volume on ${volume?.port}`
    );
}

// 25. A silent port in a played group keeps its position: XG part SysEx and GS 50 from it reach their parts,
// GS 40 from it reaches its own (missing) parts, and from a packed-away group only global SysEx applies
// (synth, seek, external playback and external seek)
{
    const m = new MIDIBuilder({ name: "silent ports", format: 1 });
    m.addTrack("A notes", 0);
    m.noteOn(480, 1, 0, 60, 100);
    m.noteOff(960, 1, 0, 60);
    m.addTrack("B controls", 1);
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x08, 0x00, 0x0b, [32])
    );
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x12, 0x19, [33])
    );
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x12, 0x19, [34])
    );
    m.addTrack("far controls", 12);
    m.addEvent(
        0,
        3,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x08, 0x02, 0x0b, [35])
    );
    m.addEvent(
        0,
        3,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x04, [64])
    );
    m.flush();
    const { parsed, synths } = run(m);
    for (const [i, s] of synths.entries()) {
        const vol = (c: number) =>
            s.midiChannels[c].midiControllers[MIDIControllers.mainVolume] >> 7;
        check(
            `25. silent B reaches A's parts, port 12 only applies its global message (${i === 0 ? "playback" : "seek"})`,
            vol(0) === 32 &&
                vol(1) === 33 &&
                vol(2) === 100 &&
                s.midiChannels.length === 16 &&
                s.midiParameters.volume === 64 / 127,
            `ch0 ${vol(0)}, ch1 ${vol(1)}, ch2 ${vol(2)}, channels ${s.midiChannels.length}`
        );
    }
    for (const seekOnLoad of [false, true]) {
        const synth = new SpessaSynthProcessor(44_100);
        const seq = new SpessaSynthSequencer(synth);
        seq.externalMIDIPlayback = true;
        const sent = new Array<number[]>();
        const sentPorts = new Array<number>();
        seq.onEventCall = (e) => {
            if (e.type !== "midiMessage") {
                return;
            }

            sent.push(e.data.message);
            sentPorts.push(e.data.port);
        };
        // Playback from the start sends the SysEx as is, skipping to the first note seeks and sends the controllers
        seq.skipToFirstNoteOn = seekOnLoad;
        seq.loadNewSongList([parsed]);
        if (!seekOnLoad) {
            seq.play();
            playFor(seq, synth, 400);
        }
        const has = (prefix: number[], port?: number) =>
            sent.some(
                (s, k) =>
                    prefix.every((b, j) => s[j] === b) &&
                    (port === undefined || sentPorts[k] === port)
            );
        check(
            `25. external ${seekOnLoad ? "seek" : "playback"} sends what reaches a channel or is global`,
            // The far global message goes out on the played port A, the part SysEx keep port B.
            // The seek sends the part SysEx as themselves too, never as controllers
            has([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b, 32], 1) &&
                has([0xf0, 0x41, 0x10, 0x42, 0x12, 0x50, 0x12, 0x19], 1) &&
                has([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04], 0) &&
                !has([0xb0, 7, 32]) &&
                !has([0xb1, 7, 33]) &&
                !has([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x12, 0x19]) &&
                !has([0xb1, 7, 34]) &&
                !has([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x02, 0x0b]) &&
                !has([0xb2, 7, 35])
        );
    }
}
// 26. The editor writes XG part messages with the full part number (channel 20 is part 20 from any port)
{
    const m = new MIDIBuilder({ name: "xg parts", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    m.addTrack("A notes", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addTrack("B notes", 1);
    m.noteOn(10, 2, 4, 60, 100);
    m.noteOff(240, 2, 4, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.modify([
        {
            ticks: 0,
            change: {
                channels: new Map([[20, { midiParams: { dryLevel: 50 } }]])
            }
        }
    ]);
    const sysEx = parsed.tracks[2].events
        .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
        .map((e) => [...e.data]);
    const starts = (d: number[], p: number[]) => p.every((b, j) => d[j] === b);
    check(
        "26. the dry level lock is XG part 20, not part 4",
        sysEx.some((d) =>
            starts(d, [0x43, 0x10, 0x4c, 0x08, 0x14, 0x11, 0x32])
        ) && sysEx.every((d) => !starts(d, [0x43, 0x10, 0x4c, 0x08, 0x04]))
    );
}
// 27. The encoder writes part messages for the port they are sent on, per group of 4
{
    const vsd = (channel: number, port: number) => [
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: channel,
                parameter: "velocitySenseDepth",
                value: 80
            },
            { port }
        )[0].data
    ];
    let threw = false;
    try {
        vsd(32, 1);
    } catch {
        threw = true;
    }
    const a = vsd(0, 1);
    const analyzedAgain = MIDIUtils.analyzeSysEx(a, 1)[0];
    const cc = MIDIUtils.fromAnalyzedMessage(
        {
            type: "Controller Change",
            channel: 20,
            controller: MIDIControllers.mainVolume,
            value: 90
        },
        { port: 1 }
    )[0];
    const dry = [
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 20,
                parameter: "dryLevel",
                value: 50
            },
            { port: 1, preferredSystem: "xg" }
        )[0].data
    ];
    const dryG1 = [
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 84,
                parameter: "dryLevel",
                value: 50
            },
            { port: 5, preferredSystem: "xg" }
        )[0].data
    ];
    let threwXG = false;
    try {
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 84,
                parameter: "dryLevel",
                value: 50
            },
            { port: 0, preferredSystem: "xg" }
        );
    } catch {
        threwXG = true;
    }
    const gsG1 = [
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 64,
                parameter: "velocitySenseDepth",
                value: 80
            },
            { port: 5 }
        )[0].data
    ];
    check(
        "27. GS 40/50 from the port, XG part numbers per group, channel messages relative to the port",
        a[4] === 0x50 &&
            a[5] === 0x11 &&
            vsd(16, 1)[4] === 0x40 &&
            vsd(36, 2)[4] === 0x40 &&
            vsd(36, 2)[5] === 0x15 &&
            vsd(16, 0)[4] === 0x50 &&
            threw &&
            "part" in analyzedAgain &&
            analyzedAgain.part === 0 &&
            (cc.statusByte as number) === 0xb4 &&
            dry[3] === 0x08 &&
            dry[4] === 0x14 &&
            dryG1[4] === 0x14 &&
            threwXG &&
            gsG1[4] === 0x50 &&
            gsG1[5] === 0x11
    );
}

// 25b. The channel count counts an XG Rcv CHANNEL from port B once: part 16 of group 0 receiving channel 1
// Needs port B only (a double port offset would also count channel 17 and miss the layer)
{
    const m = new MIDIBuilder({ name: "xg rx from B", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    m.addTrack("A", 0);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(240, 1, 1, 60);
    m.addTrack("B setup", 1);
    // Part 32 (port C, silent) receives channel 1 (port A)
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.xg(0x08, 32, 0x04, [0x01])
    );
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "25b. XG Rx from port B layers part 32 onto channel 1, the file needs ports A to C",
        parsed.midiChannelCount === 48 && parsed.usedParts.has(32),
        `${parsed.midiChannelCount} ${sortedChannels(parsed)}`
    );
}

// 26b. An XG insertion part of the second group of ports is written on that group's port by the editor
{
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(MIDIUtils.reset(0, "xg").data);
    // Insertion 1's part 2, sent on port E: channel 66
    synth.systemExclusive(MIDIUtils.xg(0x03, 0x00, 0x0c, [0x02]), { port: 4 });
    synth.setSystemParameter("xgInsertionLock", true);
    const snapshot = synth.getSnapshot();
    const m = new MIDIBuilder({ name: "insertion part", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    for (const p of [0, 4]) {
        m.addTrack(`port ${p}`, p);
        m.noteOn(480, m.tracks.length - 1, 2, 60, 100);
        m.noteOff(720, m.tracks.length - 1, 2, 60);
    }
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.applySnapshot(snapshot);
    const events = parsed.tracks[0].events;
    const part = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data[3] === 0x03 &&
            e.data[5] === 0x0c
    );
    const before = events[part - 1];
    const after = events[part + 1];
    check(
        "26b. the insertion part of channel 66 is written on port E, then the track's port again",
        snapshot.xgInsertionPartChannels[0] === 66 &&
            before?.statusByte === MIDIMessageTypes.midiPort &&
            before.data[0] === 4 &&
            after?.statusByte === MIDIMessageTypes.midiPort &&
            after.data[0] === 0 &&
            events[part].data[6] === 2,
        `part at ${part}, before ${before?.statusByte}:${before?.data[0]}, after ${after?.statusByte}:${after?.data[0]}`
    );
}

// 31d. A silent port's global block B SysEx only moves to a played port that reads it the same way:
// Notes play only on port C, which ignores 5x, so a 50 00 04 from port A keeps port A
{
    const m = new MIDIBuilder({ name: "block B send port", format: 1 });
    m.addTrack("C", 2);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addTrack("A setup", 0);
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x00, 0x04, [127])
    );
    m.flush();
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage")
            sent.push({ message: e.data.message, port: e.data.port });
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([BasicMIDI.fromArrayBuffer(m.writeMIDI())]);
    seq.play();
    playFor(seq, synth, 20);
    const volume = sent.find(
        (s) => s.message[0] === 0xf0 && s.message[5] === 0x50
    );
    check(
        "31d. a block B volume from silent port A isn't moved to port C",
        volume?.port === 0,
        `sent on ${volume?.port}`
    );
}

// 31e. A silent port's PARTIAL RESERVE reaches that port's parts, so it stays on its port
{
    const m = new MIDIBuilder({ name: "partial reserve send port", format: 1 });
    m.addTrack("A", 0);
    m.noteOn(0, 1, 0, 60, 100);
    m.noteOff(240, 1, 0, 60);
    m.addTrack("B setup", 1);
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(
            0x40,
            0x01,
            0x10,
            [10, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0]
        )
    );
    m.flush();
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage")
            sent.push({ message: e.data.message, port: e.data.port });
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([BasicMIDI.fromArrayBuffer(m.writeMIDI())]);
    seq.play();
    playFor(seq, synth, 20);
    const reserve = sent.find(
        (s) =>
            s.message[0] === 0xf0 &&
            s.message[5] === 0x40 &&
            s.message[6] === 0x01 &&
            s.message[7] === 0x10
    );
    check(
        "31e. a partial reserve from silent port B isn't moved to port A",
        reserve?.port === 1,
        `sent on ${reserve?.port}`
    );
}

// 26c. A locked XG insertion part that reached no part (sent from port -1) is written as no part
{
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(MIDIUtils.reset(0, "xg").data);
    synth.systemExclusive(MIDIUtils.xg(0x03, 0x00, 0x0c, [0x05]), { port: -1 });
    synth.setSystemParameter("xgInsertionLock", true);
    const snapshot = synth.getSnapshot();
    const m = new MIDIBuilder({ name: "insertion off", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    m.addTrack("A", 0);
    m.noteOn(480, 1, 2, 60, 100);
    m.noteOff(720, 1, 2, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    parsed.applySnapshot(snapshot);
    const part = parsed.tracks[0].events.find(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data[3] === 0x03 &&
            e.data[5] === 0x0c
    );
    check(
        "26c. the insertion part from port -1 is written as 127 (no part)",
        snapshot.xgInsertionPartChannels[0] === -1 && part?.data[6] === 0x7f,
        `written ${part?.data[6]}`
    );
}

// 29. RX PORT makes a silent port's part need channels, and external playback sends it because it reaches a channel
{
    const m = new MIDIBuilder({ name: "rx port layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B setup", 1);
    // B01 (channel 16) listens to port A, sent from the silent port B
    m.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x00, 0x01, 0x11, [0])
    );
    m.programChange(10, 1, 0, 21);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const { parsed, synths } = run(m);
    check(
        "29. RX PORT makes port B need channels, B01 and A01 both play the notes",
        parsed.midiChannelCount === 32 &&
            parsed.usedParts.has(16) &&
            parsed.usedParts.has(0),
        `${parsed.midiChannelCount} ${sortedChannels(parsed)}`
    );
    for (const [i, s] of synths.entries())
        check(
            `29. B01 listens to port A and takes its program (${i === 0 ? "playback" : "seek"})`,
            s.midiChannels.length === 32 &&
                s.midiChannels[16].rxPort === 0 &&
                s.midiChannels[16].midiParameters.rxChannel === 0 &&
                s.midiChannels[16].patch.program === 21
        );
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<number[]>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data.message);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    playFor(seq, synth, 400);
    check(
        "29. external playback sends the RX PORT message",
        sent.some((s) =>
            [0xf0, 0x41, 0x10, 0x42, 0x12, 0x00, 0x01, 0x11, 0x00].every(
                (b, j) => s[j] === b
            )
        )
    );
}

// 28. A file's F5 port select does nothing in the sequencer, internal or external
{
    const m = new MIDIBuilder({ name: "f5 file", format: 1 });
    m.addTrack("notes", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, [0xf5, 0x02, 0xf7]);
    // The same port select written as a SysEx escape
    m.addEvent(
        0,
        1,
        MIDIMessageTypes.systemExclusiveEscape,
        [0xf0, 0xf5, 0x03, 0xf7]
    );
    m.programChange(10, 1, 3, 6);
    m.noteOn(20, 1, 3, 60, 100);
    m.noteOff(960, 1, 3, 60);
    m.flush();
    const { parsed, synths } = run(m);
    for (const [i, s] of synths.entries())
        check(
            `28. the file's F5 is ignored (${i === 0 ? "playback" : "seek"})`,
            s.midiChannels.length === 16 &&
                s.midiChannels[3].patch.program === 6,
            `channels ${s.midiChannels.length}`
        );
    const extSynth = new SpessaSynthProcessor(44_100);
    const ext = new SpessaSynthSequencer(extSynth);
    ext.externalMIDIPlayback = true;
    const sent = new Array<number[]>();
    ext.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data.message);
    };
    ext.skipToFirstNoteOn = false;
    ext.loadNewSongList([parsed]);
    ext.play();
    playFor(ext, extSynth, 400);
    ext.currentTime = parsed.duration * 0.5;
    check(
        "28. external playback and seek don't send the file's F5",
        sent.every((s) => !(s[0] === 0xf0 && s[1] === 0xf5)) &&
            sent.some((s) => s[0] === 0xc3 && s[1] === 6)
    );
}

// 33. A part with Rx OFF plays nothing: no used channels, and the first note on falls back to the first note event
{
    const m = new MIDIBuilder({ name: "rx off", format: 1 });
    m.addTrack("A", 0);
    // Part 1 (channel 0) receives nothing
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "33. Rx OFF: no used channels, first note on from the note events",
        parsed.usedParts.size === 0 && parsed.firstNoteOn === 30,
        `${sortedChannels(parsed)} / ${parsed.firstNoteOn}`
    );
}

// 34. A note on with velocity 0 is a note off: the first note on and the default loop start are the real note
{
    const m = new MIDIBuilder({ name: "velocity 0", format: 1 });
    m.addTrack("A", 0);
    m.noteOn(10, 1, 0, 60, 0);
    m.noteOn(20, 1, 0, 62, 100);
    m.noteOff(480, 1, 0, 62);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "34. velocity 0 is not the first note on",
        parsed.firstNoteOn === 20 && parsed.loop.start === 20,
        `${parsed.firstNoteOn} / ${parsed.loop.start}`
    );
}

// 34b. A file without Rx or RX PORT messages: every part gets its own channel's notes, a velocity 0 note on
// Is no first note on, and a port change moves the later notes to the other port
{
    const m = new MIDIBuilder({ name: "no rx", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.noteOn(5, 1, 3, 60, 0);
    m.noteOn(15, 1, 3, 62, 100);
    m.noteOff(100, 1, 3, 62);
    m.noteOn(20, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "34b. without Rx the used channels are the note channels, the first note on is the first real note",
        sortedChannels(parsed) === "3,21" &&
            parsed.firstNoteOn === 15 &&
            parsed.midiChannelCount === 32,
        `${sortedChannels(parsed)} / ${parsed.firstNoteOn} / ${parsed.midiChannelCount}`
    );
}

// 35. A reset restores Rx: part 1 receives channel 1 only until the GS reset, the note before it reaches nobody
{
    const m = new MIDIBuilder({ name: "rx reset", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x01]));
    m.noteOn(5, 1, 0, 60, 100);
    m.noteOff(8, 1, 0, 60);
    m.systemExclusive(10, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    check(
        "35. after a reset the part receives its own channel again",
        sortedChannels(parsed) === "0" && parsed.firstNoteOn === 20,
        `${sortedChannels(parsed)} / ${parsed.firstNoteOn}`
    );
}

// 36. External playback decides the silent ports from the note events, not from the parts that play:
// Check 29's file with a global SysEx on port B, which moves to port A because no note is sent on port B
{
    const m = new MIDIBuilder({ name: "rx port layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B setup", 1);
    m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    // GS master volume
    m.systemExclusive(0, 2, MIDIUtils.gs(0x40, 0x00, 0x04, [100]));
    m.programChange(10, 1, 0, 21);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    playFor(seq, synth, 400);
    const portOf = (bytes: number[]) =>
        sent.find((s) => bytes.every((b, j) => s.message[j] === b))?.port;
    const rxPort = portOf([0xf0, 0x41, 0x10, 0x42, 0x12, 0x00, 0x01, 0x11]);
    const volume = portOf([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04]);
    check(
        "36. the RX PORT message stays on port B, the master volume goes out on port A",
        rxPort === 1 && volume === 0,
        `${rxPort} / ${volume}`
    );
}

// Seeks an external sequencer to 90 % of the song (or to the given ticks), returns what the seek sent with the ports.
// The song goes through a file unless it has events a file can't hold (raw)
const externalSeek = (m: MIDIBuilder, ticks?: number, raw = false) => {
    m.flush();
    const parsed = raw ? m : BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const seq = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    seq.externalMIDIPlayback = true;
    seq.skipToFirstNoteOn = false;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data);
    };
    seq.loadNewSongList([parsed]);
    sent.length = 0;
    if (ticks === undefined) seq.currentTime = parsed.duration * 0.9;
    else seq.currentTime = parsed.midiTicksToSeconds(ticks);
    const position = (prefix: number[], port?: number) =>
        sent.findIndex(
            (s) =>
                prefix.every((b, j) => s.message[j] === b) &&
                (port === undefined || s.port === port)
        );
    const lastPosition = (prefix: number[]) => {
        for (let i = sent.length - 1; i >= 0; i--)
            if (prefix.every((b, j) => sent[i].message[j] === b)) return i;
        return -1;
    };
    const count = (prefix: number[]) =>
        sent.filter((s) => prefix.every((b, j) => s.message[j] === b)).length;
    const dump = () => sent.map((s) => s.message.join(" ")).join(" | ");
    return { sent, position, lastPosition, count, dump };
};
// A song with one note on channel 0 at tick 480, the setup goes on track 1 before it
const seekSong = (name: string) => {
    const m = new MIDIBuilder({ name, format: 1 });
    m.addTrack("A", 0);
    m.noteOn(480, 1, 0, 60, 100);
    m.noteOff(960, 1, 0, 60);
    return m;
};

// 44. External seek: a value kept before a routing change goes out before it.
// Part 2 starts receiving channel 1 after the volume, so it must not get it
{
    const m = seekSong("kept before routing");
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    const r = externalSeek(m);
    const cc = r.position([0xb0, 7, 50]);
    const rx = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x12, 0x02]);
    check(
        "44. a kept controller goes out before the Rx change after it",
        cc !== -1 && rx !== -1 && cc < rx,
        `${cc} / ${rx}: ${r.dump()}`
    );
}

// 45. External seek: a reset drops the values kept before it
{
    const m = seekSong("reset drops");
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    m.tracks[1].pushEvents(MIDIUtils.reset(10, "gs"));
    m.controllerChange(20, 1, 0, MIDIControllers.pan, 20);
    const r = externalSeek(m);
    check(
        "45. the volume before the file's reset isn't sent, the pan after it is",
        r.count([0xb0, 7, 50]) === 0 && r.count([0xb0, 10, 20]) === 1,
        r.dump()
    );
}

// 46. External seek: the last written value wins across the controller and the part SysEx forms
{
    const sysEx = [0xf0, ...MIDIUtils.gs(0x40, 0x11, 0x19, [60])];
    const ccFirst = seekSong("cc then sysex");
    ccFirst.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    ccFirst.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
    const a = externalSeek(ccFirst);
    const sysExFirst = seekSong("sysex then cc");
    sysExFirst.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
    sysExFirst.controllerChange(10, 1, 0, MIDIControllers.mainVolume, 50);
    const b = externalSeek(sysExFirst);
    check(
        "46. the part SysEx goes out as itself after the earlier controller",
        a.position(sysEx) !== -1 &&
            a.position([0xb0, 7, 50]) < a.position(sysEx) &&
            a.count([0xb0, 7, 60]) === 0,
        a.dump()
    );
    check(
        "46. the controller goes out after the earlier part SysEx",
        b.position(sysEx) !== -1 &&
            b.position(sysEx) < b.position([0xb0, 7, 50]) &&
            b.count([0xb0, 7, 60]) === 0,
        b.dump()
    );
}

// 47. External seek: GM mode receives GS part SysEx like GS does, so the part level is a kept value there too:
// One copy goes out after the GM System On, after the kept volume it replaces, and no controller replaces it
{
    const m = seekSong("gm sysex");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "gm"));
    m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
    m.systemExclusive(20, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
    const r = externalSeek(m);
    const gm = r.position([0xf0, 0x7e, 0x7f, 0x09, 0x01]);
    const sysEx = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19]);
    check(
        "47. the GS part SysEx in GM mode goes out once, after the GM System On and the kept volume",
        gm !== -1 &&
            gm < sysEx &&
            r.position([0xb0, 7, 50]) < sysEx &&
            r.count([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19]) === 1 &&
            r.count([0xb0, 7, 60]) === 0,
        r.dump()
    );
}

// 48. External seek: thousands of changes of one controller are sent once
{
    const m = seekSong("budget");
    for (let i = 0; i < 2000; i++)
        m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, i % 128);
    const r = externalSeek(m);
    check(
        "48. 2000 volume changes go out as one",
        r.count([0xb0, 7]) === 1,
        String(r.count([0xb0, 7]))
    );
}

// 49. External seek: Reset All Controllers drops the kept values it resets
{
    const m = seekSong("cc 121 drops");
    m.controllerChange(0, 1, 0, MIDIControllers.modulationWheel, 100);
    m.pitchWheel(0, 1, 0, 1000);
    m.controllerChange(10, 1, 0, MIDIControllers.resetAllControllers, 0);
    const r = externalSeek(m);
    check(
        "49. the modulation and pitch wheel before CC 121 aren't sent",
        r.count([0xb0, 1, 100]) === 0 &&
            r.count([0xe0, 1000 & 0x7f, 1000 >> 7]) === 0 &&
            r.count([0xb0, 121]) === 1,
        r.dump()
    );
}

// 50. External seek: a drum setup SysEx keeps its place before the program change after it
{
    const m = seekSong("drum setup order");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    // Drum setup 1, note 36, level
    m.systemExclusive(10, 1, MIDIUtils.xg(0x30, 36, 0x02, [100]));
    m.programChange(20, 1, 9, 25);
    const r = externalSeek(m);
    const drum = r.position([0xf0, 0x43, 0x10, 0x4c, 0x30, 36, 0x02]);
    const program = r.position([0xc9, 25]);
    check(
        "50. the drum setup comes before the program change",
        drum !== -1 && program !== -1 && drum < program,
        r.dump()
    );
}

// 51. External seek: a part SysEx from a port above the song's channels that reaches one of them is sent
// As itself, like playback sends it. The voice messages from that port are dropped
{
    const m = seekSong("above the count");
    m.addTrack("B", 1);
    m.systemExclusive(0, 2, MIDIUtils.xg(0x08, 0x03, 0x0b, [70]));
    m.controllerChange(0, 2, 3, MIDIControllers.mainVolume, 71);
    const r = externalSeek(m);
    check(
        "51. the XG part SysEx from port B goes out on port B, the controller from port B doesn't",
        r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x03, 0x0b, 70], 1) !== -1 &&
            r.count([0xb3, 7]) === 0,
        r.dump()
    );
}

// 52. External seek: a kept part SysEx goes out before a later Reset All Controllers that resets its value
{
    const m = seekSong("cc 121 after sysex");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    // Part 1 portamento switch on
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x67, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.resetAllControllers, 0);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x67]);
    const reset = r.lastPosition([0xb0, 121]);
    check(
        "52. the portamento switch SysEx isn't sent after CC 121",
        reset !== -1 && sysEx < reset && r.count([0xb0, 65]) === 0,
        r.dump()
    );
}

// 53. External seek: a kept part SysEx goes out before a later NRPN that writes the same controller
{
    const m = seekSong("nrpn after sysex");
    // Part 1 vibrato rate, then the NRPN vibrato rate (CC 76) on channel 0
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x30, [80]));
    m.nonRegisteredParameter(10, 1, 0, (0x01 << 7) | 0x08, 0x30 << 7);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x30]);
    const data = r.lastPosition([0xb0, 6, 0x30]);
    check(
        "53. the vibrato rate SysEx goes out before the NRPN data entry",
        sysEx !== -1 &&
            data !== -1 &&
            sysEx < data &&
            r.count([0xb0, 76]) === 0,
        r.dump()
    );
}

// 54. External seek: the last note goes out as CC 84 only where portamento is on at the end,
// Also when portamento is turned on after the note. With portamento off it would glide the next note
{
    const on = seekSong("portamento on after the note");
    on.controllerChange(600, 1, 0, MIDIControllers.portamentoOnOff, 127);
    const a = externalSeek(on);
    const off = externalSeek(seekSong("portamento off"));
    check(
        "54. CC 84 = 60 after portamento on, none with portamento off",
        a.count([0xb0, 65, 127]) === 1 &&
            a.count([0xb0, 84, 60]) === 1 &&
            off.count([0xb0, 84]) === 0,
        `${a.dump()} || ${off.dump()}`
    );
}

// 55. External seek: a routing change in the middle doesn't send the CC 84 of a note,
// Portamento is off again at the end
{
    const m = seekSong("portamento note before routing");
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
    m.systemExclusive(600, 1, MIDIUtils.gs(0x40, 0x16, 0x02, [0x05]));
    m.controllerChange(700, 1, 0, MIDIControllers.portamentoOnOff, 0);
    const r = externalSeek(m);
    check("55. no CC 84 is sent", r.count([0xb0, 84]) === 0, r.dump());
}

// 58. External seek: a global value written in two forms, the later one comes last.
// GS master volume, then the universal master volume
{
    const m = seekSong("global forms");
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x00, 0x04, [127]));
    m.systemExclusive(10, 1, MIDIUtils.deviceControl(0x01, [0x00, 0x40]));
    const r = externalSeek(m);
    const gs = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04]);
    const universal = r.position([0xf0, 0x7f, 0x7f, 0x04, 0x01]);
    check(
        "58. the universal master volume comes after the GS one",
        gs !== -1 && gs < universal,
        r.dump()
    );
}

// 59. External seek: CC 121 resets a controller whose older value came as a part SysEx.
// The SysEx portamento switch, then CC 65 on channel 0, then CC 121: portamento ends off like in the file
{
    const m = seekSong("cc 121 after two forms");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x67, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.portamentoOnOff, 127);
    m.controllerChange(30, 1, 0, MIDIControllers.resetAllControllers, 0);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x67]);
    const reset = r.lastPosition([0xb0, 121]);
    check(
        "59. the portamento switch SysEx goes out before CC 121",
        reset !== -1 && sysEx < reset && r.count([0xb0, 65]) === 0,
        r.dump()
    );
}

// 60. External seek: an NRPN writes a controller whose older values came as a SysEx and a controller.
// XG cutoff SysEx, CC 74 on channel 0, then the NRPN cutoff on channel 0
{
    const m = seekSong("nrpn after two forms");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x18, [80]));
    m.controllerChange(20, 1, 0, MIDIControllers.brightness, 90);
    m.nonRegisteredParameter(30, 1, 0, (0x01 << 7) | 0x20, 0x30 << 7);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x18]);
    const data = r.lastPosition([0xb0, 6, 0x30]);
    check(
        "60. the cutoff SysEx goes out before the NRPN data entry, the replaced CC 74 not at all",
        sysEx !== -1 &&
            data !== -1 &&
            sysEx < data &&
            r.count([0xb0, 74]) === 0,
        r.dump()
    );
}

// 61. External seek: GM2 Global Parameter Control messages for different parameters are all sent
{
    const m = seekSong("gm2 global parameters");
    const gm2 = (slot: number, parameter: number, value: number) =>
        MIDIUtils.deviceControl(0x05, [1, 1, 1, 1, slot, parameter, value]);
    m.systemExclusive(10, 1, gm2(1, 0, 4));
    m.systemExclusive(20, 1, gm2(2, 0, 2));
    m.systemExclusive(30, 1, gm2(1, 1, 0x40));
    const r = externalSeek(m);
    const at = (slot: number, parameter: number) =>
        r.position([0xf0, 0x7f, 0x7f, 0x04, 0x05, 1, 1, 1, 1, slot, parameter]);
    check(
        "61. reverb type, chorus type and reverb time all go out, the reverb time after the reverb type",
        at(1, 0) !== -1 && at(2, 0) !== -1 && at(1, 0) < at(1, 1),
        r.dump()
    );
}

// 62. External seek: a CC 84 from the file is used up by the next note, so it isn't sent again
{
    const m = seekSong("cc 84 used by a note");
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
    const r = externalSeek(m);
    check("62. no CC 84 = 50", r.count([0xb0, 84, 50]) === 0, r.dump());
}

// 63. External seek: an unknown SysEx may change how the kept values apply, so they go out before it.
// CC 7 on channel 1, then GS Rx. Volume OFF for part 2 (40 12 0C, unknown to the analyzer)
{
    const m = seekSong("unknown sysex");
    m.controllerChange(0, 1, 1, MIDIControllers.mainVolume, 40);
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x0c, [0x00]));
    const r = externalSeek(m);
    const cc = r.position([0xb1, 7, 40]);
    const sysEx = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x12, 0x0c]);
    check(
        "63. the volume goes out before the Rx. Volume SysEx",
        cc !== -1 && sysEx !== -1 && cc < sysEx,
        r.dump()
    );
}

// 64. External seek: GM2 Global Parameter Control messages with several parameters keep their place.
// Both start with the chorus mod rate and differ in their second parameter, both are sent
{
    const m = seekSong("gm2 several parameters");
    m.systemExclusive(
        10,
        1,
        MIDIUtils.deviceControl(0x05, [1, 1, 1, 1, 2, 1, 10, 2, 20])
    );
    m.systemExclusive(
        20,
        1,
        MIDIUtils.deviceControl(0x05, [1, 1, 1, 1, 2, 1, 10, 3, 30])
    );
    const r = externalSeek(m);
    check(
        "64. both GM2 messages go out",
        r.count([0xf0, 0x7f, 0x7f, 0x04, 0x05, 1, 1, 1, 1, 2, 1, 10, 2, 20]) ===
            1 &&
            r.count([
                0xf0, 0x7f, 0x7f, 0x04, 0x05, 1, 1, 1, 1, 2, 1, 10, 3, 30
            ]) === 1,
        r.dump()
    );
}

// 65. External seek: a SysEx escape carrying a GS reset drops the values kept before it
{
    const m = seekSong("escaped reset");
    m.controllerChange(0, 1, 0, MIDIControllers.modulationWheel, 100);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusiveEscape, [
        0xf0,
        ...MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00])
    ]);
    const r = externalSeek(m);
    check(
        "65. the modulation before the escaped reset isn't sent",
        r.count([0xb0, 1, 100]) === 0,
        r.dump()
    );
}

// 66. External seek: a data increment changes the selected parameter from its current value,
// So a kept SysEx of that parameter goes out before it. XG bend pitch control, then RPN 0 and CC 96
{
    const m = seekSong("data increment");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x23, [66]));
    m.controllerChange(20, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    m.controllerChange(20, 1, 0, MIDIControllers.registeredParameterLSB, 0);
    m.controllerChange(30, 1, 0, MIDIControllers.dataIncrement, 0);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x23]);
    const increment = r.position([0xb0, 96]);
    check(
        "66. the bend pitch control SysEx goes out before the data increment",
        sysEx !== -1 && increment !== -1 && sysEx < increment,
        r.dump()
    );
}

// 67. External seek: CC 121 writes every RP-15 controller, also one already back at its default.
// The SysEx portamento switch ON, then CC 65 = 0 and CC 121 on channel 0: portamento ends off
{
    const m = seekSong("cc 121 at the default");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x00, 0x67, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.portamentoOnOff, 0);
    m.controllerChange(30, 1, 0, MIDIControllers.resetAllControllers, 0);
    const r = externalSeek(m);
    const sysEx = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x67]);
    const reset = r.lastPosition([0xb0, 121]);
    check(
        "67. the portamento switch SysEx isn't sent after CC 121",
        reset !== -1 && sysEx < reset,
        r.dump()
    );
}

// 68. External seek: a mono part playing a held key again after a note off uses up the CC 84 from the file
{
    const m = new MIDIBuilder({ name: "mono restore", format: 1 });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.monoModeOn, 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOn(20, 1, 0, 64, 100);
    m.controllerChange(30, 1, 0, MIDIControllers.portamentoControl, 50);
    m.noteOff(40, 1, 0, 64);
    m.noteOff(50, 1, 0, 60);
    m.noteOn(480, 1, 0, 67, 100);
    m.noteOff(960, 1, 0, 67);
    const r = externalSeek(m, 400);
    check("68. no CC 84 = 50", r.count([0xb0, 84, 50]) === 0, r.dump());
}

// 69. External seek: a SysEx escape carrying a GS reset resets the tracked parts too,
// So the note played with portamento on before it isn't sent as CC 84
{
    const m = new MIDIBuilder({
        name: "escaped reset and portamento",
        format: 1
    });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(20, 1, 0, 60);
    m.addEvent(30, 1, MIDIMessageTypes.systemExclusiveEscape, [
        0xf0,
        ...MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00])
    ]);
    m.noteOn(480, 1, 1, 60, 100);
    m.noteOff(960, 1, 1, 60);
    const r = externalSeek(m, 400);
    check("69. no CC 84 = 60", r.count([0xb0, 84, 60]) === 0, r.dump());
}

// 70. External seek: a CC 84 the next note used up by gliding isn't sent, also when a data increment
// Sends everything kept before the note
{
    const m = seekSong("cc 84 used by a glide");
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoTime, 10);
    m.controllerChange(5, 1, 0, MIDIControllers.portamentoControl, 50);
    m.controllerChange(10, 1, 0, MIDIControllers.dataIncrement, 0);
    const r = externalSeek(m);
    check("70. no CC 84 is sent", r.count([0xb0, 84]) === 0, r.dump());
}

// 72. External seek: a pending CC 84 (the next note didn't glide, portamento time 0) is sent with the last note
{
    const m = seekSong("pending cc 84");
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
    m.controllerChange(10, 1, 0, MIDIControllers.portamentoTime, 0);
    const r = externalSeek(m);
    check(
        "72. CC 84 = 60 at the end, not 50",
        r.count([0xb0, 84, 60]) === 1 && r.count([0xb0, 84, 50]) === 0,
        r.dump()
    );
}

// 73. External seek: Reset All Controllers resets the poly pressure, a kept poly pressure isn't sent after it
{
    const m = seekSong("poly pressure and cc 121");
    m.polyPressure(0, 1, 0, 60, 90);
    m.controllerChange(10, 1, 0, MIDIControllers.resetAllControllers, 0);
    const r = externalSeek(m);
    const pressure = r.lastPosition([0xa0, 60, 90]);
    check(
        "73. no poly pressure after CC 121",
        pressure < r.lastPosition([0xb0, 121]),
        r.dump()
    );
}

// 74. External seek: a SysEx escape with raw bytes goes out after the kept values written before it
{
    const m = seekSong("raw escape");
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 0);
    m.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusiveEscape,
        [0xb0, 0x07, 0x7f]
    );
    const r = externalSeek(m);
    const cc = r.position([0xb0, 7, 0]);
    const escape = r.position([0xb0, 7, 0x7f]);
    check(
        "74. CC 7 = 0 goes out before the escape",
        cc !== -1 && escape !== -1 && cc < escape,
        r.dump()
    );
}

// 75. External seek: a GS SysEx in GM mode from a silent port above the song's channels
// Is decided like playback decides it: the GS master volume is global, so it goes out on the played port A
{
    const m = seekSong("global from port B in GM");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "gm"));
    m.addTrack("B setup", 1);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x40, 0x00, 0x04, [100]));
    const r = externalSeek(m);
    check(
        "75. the GS master volume goes out on port A",
        r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04], 0) !== -1,
        r.dump()
    );
}

// 76. External seek: a SysEx escape on a port above the song's channels is dropped like playback drops it,
// So the escaped reset in it doesn't drop the values kept before it
{
    const m = seekSong("escaped reset from port B");
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    m.controllerChange(0, 1, 0, MIDIControllers.pan, 20);
    m.addTrack("B", 1);
    m.addEvent(10, 2, MIDIMessageTypes.systemExclusiveEscape, [
        0xf0,
        ...MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00])
    ]);
    const r = externalSeek(m);
    check(
        "76. CC 7 and CC 10 still go out",
        r.count([0xb0, 7, 50]) === 1 && r.count([0xb0, 10, 20]) === 1,
        r.dump()
    );
}

// 77. External seek: the High Resolution Velocity Prefix (CC 88) belongs to the next note, it isn't sent
{
    const m = seekSong("velocity prefix");
    m.controllerChange(0, 1, 0, MIDIControllers.undefinedCC88, 5);
    const r = externalSeek(m);
    check("77. no CC 88", r.count([0xb0, 88]) === 0, r.dump());
}

// 78. External seek: a poly pressure with a key of 128 or more (a damaged file) goes out as it is, like playback
// Sends it, and isn't kept in another channel's slots
{
    const m = seekSong("poly pressure key above 127");
    m.addEvent(0, 1, MIDIMessageTypes.polyPressure, [0x85, 0x40]);
    const r = externalSeek(m);
    check(
        "78. A0 85 40 goes out as it is, no B1 05 40",
        r.count([0xa0, 0x85, 0x40]) === 1 && r.count([0xb1, 0x05, 0x40]) === 0,
        r.dump()
    );
}

// 79. External seek: a controller number of 128 or more (a damaged file) writes nothing the tracker follows,
// So it doesn't replace a kept controller of another part
{
    const m = seekSong("controller above 127");
    m.controllerChange(0, 1, 1, MIDIControllers.undefinedCC3, 77);
    m.addEvent(10, 1, MIDIMessageTypes.controllerChange, [0x96, 0x10]);
    const r = externalSeek(m);
    check(
        "79. CC 3 on channel 1 still goes out, B0 96 10 too",
        r.count([0xb1, 3, 77]) === 1 && r.count([0xb0, 0x96, 0x10]) === 1,
        r.dump()
    );
}

// 80. External seek: a SysEx split into packets keeps its place. The first packet has no F7,
// An escape continues it
{
    const m = seekSong("split sysex");
    m.systemExclusive(0, 1, [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b]);
    m.addEvent(1, 1, MIDIMessageTypes.systemExclusiveEscape, [0x64, 0xf7]);
    const short = externalSeek(m);
    // A first packet that already carries a value, with another track's program change before the continuation
    const v = seekSong("split sysex with a value");
    v.systemExclusive(0, 1, [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b, 0x64]);
    v.addTrack("other", 0);
    v.programChange(0, 2, 3, 5);
    v.addEvent(1, 1, MIDIMessageTypes.systemExclusiveEscape, [0x00, 0xf7]);
    const valued = externalSeek(v);
    const packet = valued.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b]);
    const program = valued.position([0xc3, 5]);
    const escape = valued.position([0x00, 0xf7]);
    check(
        "80. the packets go out in file order",
        short.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b]) <
            short.position([0x64, 0xf7]) &&
            short.position([0xf0, 0x43]) !== -1 &&
            packet !== -1 &&
            packet < program &&
            program < escape,
        valued.dump()
    );
}

// 81. External seek: a system reset (FF) isn't sent, on the song's port or above its channels.
// Playback ignores it, so it doesn't drop the kept values
{
    const m = seekSong("reset from port B");
    m.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 50);
    m.addEvent(5, 1, MIDIMessageTypes.reset, []);
    m.addTrack("B", 1);
    m.addEvent(10, 2, MIDIMessageTypes.reset, []);
    // A file can't hold a system reset (FF is a meta event there)
    const r = externalSeek(m, undefined, true);
    check(
        "81. CC 7 = 50 still goes out, the FF doesn't",
        r.count([0xb0, 7, 50]) === 1 && r.count([0xff]) === 0,
        r.dump()
    );
}

// 82. External seek: CC 10 also turns random pan off, so a kept CC 10 goes out before a message sent at once
// That turns random pan on. The XG pan 0 (random) is a first packet without F7, so it isn't kept
{
    const m = seekSong("random pan");
    m.controllerChange(0, 1, 0, MIDIControllers.pan, 64);
    m.systemExclusive(10, 1, [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0e, 0x00]);
    const r = externalSeek(m);
    const pan = r.position([0xb0, 10, 64]);
    const random = r.position([0xf0, 0x43, 0x10, 0x4c, 0x08, 0x00, 0x0e]);
    check(
        "82. CC 10 goes out before the random pan",
        pan !== -1 && random !== -1 && pan < random,
        r.dump()
    );
}

// 83. External seek: a damaged note (a velocity of 128 or more) is still a note, the seek never sends it
{
    const m = seekSong("damaged note");
    m.addEvent(0, 1, MIDIMessageTypes.noteOn, [0x40, 0x85]);
    m.addEvent(10, 1, MIDIMessageTypes.noteOff, [0x40, 0x00]);
    const r = externalSeek(m);
    check(
        "83. no note on is sent",
        r.sent.every((s) => (s.message[0] & 0xf0) !== 0x90),
        r.dump()
    );
}

// 84. External seek: nothing goes out between the packets of a split SysEx, a voice message would end it.
// A kept CC 10, then a GS part volume packet without F7 that the analyzer still reads, then its continuation
{
    const m = seekSong("split sysex with a kept value");
    m.controllerChange(0, 1, 0, MIDIControllers.pan, 20);
    // The analyzer reads a GS message of 10 bytes and more, the end isn't checked
    m.systemExclusive(
        10,
        1,
        [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x64, 0x00, 0x00]
    );
    m.addEvent(11, 1, MIDIMessageTypes.systemExclusiveEscape, [0x0c, 0xf7]);
    const r = externalSeek(m);
    const packet = r.position([0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19]);
    const continuation = r.position([0x0c, 0xf7]);
    check(
        "84. the continuation comes right after the packet",
        packet !== -1 && continuation === packet + 1,
        r.dump()
    );
}

// 85. External seek: a damaged poly pressure doesn't replace the kept poly pressure of another key
{
    const m = seekSong("damaged poly pressure");
    m.polyPressure(0, 1, 0, 0x3e, 0x40);
    m.addEvent(10, 1, MIDIMessageTypes.polyPressure, [0x3c, 0x85]);
    const r = externalSeek(m);
    check(
        "85. A0 3E 40 is still sent",
        r.count([0xa0, 0x3e, 0x40]) === 1,
        r.dump()
    );
}

// 86. External seek: a damaged CC 84 (a value of 128 or more) is pending at the seek point,
// But its value can't be sent as a CC 84
{
    const m = seekSong("damaged cc 84");
    m.addEvent(0, 1, MIDIMessageTypes.controllerChange, [0x54, 0x85]);
    const r = externalSeek(m, 400);
    check("86. no CC 84 is sent", r.count([0xb0, 84]) === 0, r.dump());
}

// 89. The seek follows Rx: part 2 listens to channel 0 alone (part 0 has Rx OFF), portamento on, one note on channel 0.
// The synthesizer seek leaves the portamento note on part 2 only (the test synthesizer has no sound bank, so
// Playback never plays the note and can't be compared), the external seek sends CC 84 for part 2 on channel 0
{
    const build = (ticks: number[]) => {
        const m = new MIDIBuilder({
            name: "seek after an rx change",
            format: 1
        });
        m.addTrack("A", 0);
        m.systemExclusive(ticks[0], 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
        m.systemExclusive(ticks[0], 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x00]));
        m.controllerChange(
            ticks[1],
            1,
            0,
            MIDIControllers.portamentoOnOff,
            127
        );
        m.noteOn(480, 1, 0, 60, 100);
        m.noteOff(960, 1, 0, 60);
        return m;
    };
    const m = build([0, 10]);
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const seek = new SpessaSynthProcessor(44_100);
    const seekSeq = new SpessaSynthSequencer(seek);
    seekSeq.loadNewSongList([parsed]);
    seekSeq.currentTime = parsed.duration * 0.8;
    const notes = seek.midiChannels
        .slice(0, 4)
        .map(
            (c) =>
                (c as unknown as { lastPortamentoNote: number })
                    .lastPortamentoNote
        )
        .join(",");
    check(
        "89. the synthesizer seek leaves the portamento note on part 2 only",
        notes === "-1,-1,60,-1",
        notes
    );
    const e = externalSeek(build([0, 10]));
    check(
        "89. the external seek sends CC 84 = 60 on channel 0 for part 2",
        e.count([0xb0, 84, 60]) === 1 && e.count([0xb2, 84]) === 0,
        e.dump()
    );
}

// 90. External seek: the CC 84 of a part's note goes on the channel the part receives at the end.
// Parts 1 and 2 swap their channels after the note on channel 0
{
    const m = seekSong("portamento note after an rx swap");
    m.systemExclusive(600, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x01]));
    m.systemExclusive(610, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.controllerChange(620, 1, 1, MIDIControllers.portamentoOnOff, 127);
    const r = externalSeek(m);
    check(
        "90. CC 84 = 60 goes on channel 1, nothing on channel 0",
        r.count([0xb1, 84, 60]) === 1 && r.count([0xb0, 84]) === 0,
        r.dump()
    );
}

// 91. External seek: two parts that receive one channel and want the same note get one CC 84 on that channel.
// When only one has portamento on, neither gets it, it would make the other glide
{
    const same = seekSong("portamento note on a layer");
    same.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    same.controllerChange(10, 1, 0, MIDIControllers.portamentoOnOff, 127);
    const a = externalSeek(same);
    const mixed = seekSong("portamento on for one layered part");
    mixed.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
    mixed.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    const b = externalSeek(mixed);
    check(
        "91. one CC 84 for the layered parts with the same note, none when one has portamento off",
        a.count([0xb0, 84, 60]) === 1 &&
            a.count([0xb1, 84]) === 0 &&
            b.count([0xb0, 84]) === 0 &&
            b.count([0xb1, 84]) === 0,
        `${a.dump()} || ${b.dump()}`
    );
}

// 91b. External seek: two layered parts with portamento on that played different notes get no CC 84.
// Part 2 plays note 64 on channel 1, then moves to channel 0 where part 1 played note 60
{
    const m = new MIDIBuilder({ name: "layer with two notes", format: 1 });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.portamentoOnOff, 127);
    m.controllerChange(0, 1, 1, MIDIControllers.portamentoOnOff, 127);
    m.noteOn(100, 1, 0, 60, 100);
    m.noteOff(150, 1, 0, 60);
    m.noteOn(200, 1, 1, 64, 100);
    m.noteOff(250, 1, 1, 64);
    m.systemExclusive(300, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.noteOn(960, 1, 2, 70, 100);
    m.noteOff(1000, 1, 2, 70);
    const r = externalSeek(m, 500);
    const before = externalSeek(m, 280);
    check(
        "91b. before the move each part gets its CC 84",
        before.count([0xb0, 84, 60]) === 1 &&
            before.count([0xb1, 84, 64]) === 1,
        before.dump()
    );
    check(
        "91b. no CC 84 for layered parts that want different notes",
        r.count([0xb0, 84]) === 0 && r.count([0xb1, 84]) === 0,
        r.dump()
    );
}

// 92. External seek: a data entry that writes a controller on only one of two parts on a channel doesn't
// Replace the kept controller for the other part. Part 1 selects the NRPN vibrato rate before part 2 joins channel 0
{
    const m = seekSong("data entry on one layered part");
    m.controllerChange(
        0,
        1,
        0,
        MIDIControllers.nonRegisteredParameterMSB,
        0x01
    );
    m.controllerChange(
        0,
        1,
        0,
        MIDIControllers.nonRegisteredParameterLSB,
        0x08
    );
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.controllerChange(20, 1, 0, MIDIControllers.vibratoRate, 50);
    m.controllerChange(30, 1, 0, MIDIControllers.dataEntryMSB, 0x30);
    const r = externalSeek(m);
    const cc = r.position([0xb0, 76, 50]);
    const data = r.lastPosition([0xb0, 6, 0x30]);
    check(
        "92. CC 76 goes out before the data entry",
        cc !== -1 && data !== -1 && cc < data,
        r.dump()
    );
}

// 93. External seek: the NRPN is selected while both parts receive the channel, so the data entry writes the
// Controller on both and replaces the kept one. Nothing is sent that the data entry overwrites
{
    const m = seekSong("data entry on a layer");
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.controllerChange(
        10,
        1,
        0,
        MIDIControllers.nonRegisteredParameterMSB,
        0x01
    );
    m.controllerChange(
        10,
        1,
        0,
        MIDIControllers.nonRegisteredParameterLSB,
        0x08
    );
    m.controllerChange(20, 1, 0, MIDIControllers.vibratoRate, 50);
    m.controllerChange(30, 1, 0, MIDIControllers.dataEntryMSB, 0x30);
    const r = externalSeek(m);
    check(
        "93. the replaced CC 76 is not sent",
        r.count([0xb0, 76]) === 0 && r.lastPosition([0xb0, 6, 0x30]) !== -1,
        r.dump()
    );
}

// 94. External seek: a value kept before a SysEx the synth has no sound for goes out before it, as the device may
// Apply that SysEx. Here XG Rcv VOLUME OFF on part 3 after its volume, the device must get the volume first
{
    const m = seekSong("kept before an ignored parameter");
    m.tracks[1].pushEvents(MIDIUtils.reset(0, "xg"));
    m.controllerChange(0, 1, 3, MIDIControllers.mainVolume, 40);
    const rcvVolumeOff = MIDIUtils.xg(0x08, 0x03, 0x39, [0x00]);
    m.systemExclusive(100, 1, rcvVolumeOff);
    const r = externalSeek(m, 200);
    const cc = r.position([0xb3, 7, 40]);
    const rx = r.position([0xf0, ...rcvVolumeOff.slice(0, -1)]);
    check(
        "94. the kept volume goes out before the XG Rcv VOLUME OFF after it",
        cc !== -1 && rx !== -1 && cc < rx,
        `${cc} / ${rx}: ${r.dump()}`
    );
}

// 95. XG bulk dumps on a port without notes: a dump with part entries stays on its port as one message.
// A SYSTEM dump moves to a played port like a single master volume. Playback and the external seek agree
{
    const bulk = (address: number[], data: number[]) => {
        const body = [
            data.length >> 7,
            data.length & 0x7f,
            ...address,
            ...data
        ];
        const sum = body.reduce((a, b) => a + b, 0);
        return [0x43, 0x00, 0x4c, ...body, (0x80 - (sum & 0x7f)) & 0x7f, 0xf7];
    };
    const part = new Array<number>(0x29).fill(0x40);
    part[0x03] = 0x10;
    part[0x04] = 0x01;
    const partDump = bulk([0x08, 0x01, 0x00], part);
    const systemDump = bulk(
        [0x00, 0x00, 0x00],
        [0x00, 0x04, 0x00, 0x00, 0x64, 0x00, 0x40]
    );
    const song = () => {
        const m = new MIDIBuilder({ name: "xg dumps on port B", format: 1 });
        m.addTrack("A", 0);
        m.addTrack("B setup", 1);
        m.systemExclusive(0, 2, partDump);
        m.systemExclusive(0, 2, systemDump);
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
        return m;
    };
    const m = song();
    m.flush();
    const parsed = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.externalMIDIPlayback = true;
    const sent = new Array<{ message: number[]; port: number }>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") sent.push(e.data);
    };
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([parsed]);
    seq.play();
    playFor(seq, synth, 400);
    const ports = (
        list: { message: number[]; port: number }[],
        bytes: number[]
    ) =>
        list
            .filter(
                (s) =>
                    s.message.length === bytes.length + 1 &&
                    bytes.every((b, j) => s.message[j + 1] === b)
            )
            .map((s) => s.port);
    const playedPart = ports(sent, partDump);
    const playedSystem = ports(sent, systemDump);
    check(
        "95. playback: the part dump goes out whole on port B, the SYSTEM dump on port A",
        playedPart.length > 0 &&
            playedPart.every((p) => p === 1) &&
            playedSystem.length > 0 &&
            playedSystem.every((p) => p === 0),
        `${playedPart.join(",")} / ${playedSystem.join(",")}`
    );
    const r = externalSeek(song(), 200);
    const seekPart = ports(r.sent, partDump);
    const seekSystem = ports(r.sent, systemDump);
    check(
        "95. external seek: the part dump goes out whole on port B, the SYSTEM dump on port A",
        seekPart.length === 1 &&
            seekPart[0] === 1 &&
            seekSystem.length === 1 &&
            seekSystem[0] === 0,
        `${seekPart.join(",")} / ${seekSystem.join(",")}: ${r.dump()}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
