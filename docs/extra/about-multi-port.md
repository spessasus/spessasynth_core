---
title: About Multi-Port MIDI Files
---

# About Multi-Port MIDI Files

The standard MIDI protocol limits the number of channels to 16 per MIDI port,
which can restrict the versatility of MIDI files.
To overcome this limitation, MIDI supports meta-messages to specify the MIDI port for each track.

## The Meta Message

**Meta Status:** `0x21`  
**Data:** `pp` (Port Number)

> **Note**
>
> Description adapted from [Mixage Software](https://www.mixagesoftware.com/en/midikit/help/HTML/meta_events.html)

This optional meta-event typically appears at the beginning of a track, before any MIDI events.
It specifies which MIDI port (or bus) the track's events will use.
The data byte `pp` indicates the port number, where `0` corresponds to the first MIDI port in the system.

While the MIDI spec limits each MIDI port to 16 channels (0-15),
multiple ports can be used to extend the number of channels available.
This meta-event allows for distinguishing events on different ports, effectively enabling more channels at once.

> **Important**
>
> Multiple Port events in a track are acceptable if the track needs to switch ports mid-way.

## Yamaha's Port Event

XGworks and the MU series song players write the port as a sequencer-specific meta event instead:

**Meta Status:** `0x7F`  
**Data:** `43 00 01 pp` (exactly these four bytes)

`pp` is `0` to `3` for ports A to D, and `FF` means no port.
SpessaSynth reads it exactly like the standard port event.
In a track, the port events act in order, whichever kind they are.

## SpessaSynth Implementation

The ports are mapped when the MIDI file is parsed ({@link BasicMIDI.portChannelOffsetMap},
{@link BasicMIDI.midiChannelCount}) and the {@link SpessaSynthSequencer} adds the synthesizer channels the file needs
when it is loaded. It never removes channels.

Here is how SpessaSynth handles multi-port MIDI files.
It seems to work with various multi-port files and might be helpful for others implementing this functionality as well.

> **Note**
>
> This is specific to SpessaSynth's implementation and may differ in other MIDI tools.

1. A port event counts only with a port up to `127`. A larger value (Yamaha's `FF` included) is ignored like a missing
   event, also in the middle of a track.
2. Each track starts on the last port event at the tick of its first one, and its events before it use this port too.
   Tracks without notes get their port too, they often hold the channel setup (MuseScore writes the port event after it).
   A format 0 file that sends its setup, then several port events at the same tick, starts on the last one.
3. Tracks without a port event: when every such track with notes has a port name and there is at least one,
   the names give the ports. `A<num>` or `PartA` is port `0`, `B<num>` or `PartB` is port `1`, and so on up to `D`.
   **This is a different method of achieving multiple ports and MIDI files that use it do not use the meta message.**
   The other tracks without a port use the lowest port that plays notes.
4. The played ports are the ones where a note plays. When no note plays on a port that a port event or a name gives,
   the port numbers say nothing about routing and every port uses the first 16 channels.
5. A port number is a device port: its group of 4 is `port >> 2` and its position in it is `port & 3`,
   where XG part numbers and GS block addresses expect it. Whole empty groups are packed away:
   the groups with a played port become device groups `0, 1, 2...` in order, the groups named only by silent ports
   follow, and every port keeps its position. The channel offset of a port is `16 * (4 * device group + position)`.
    - A file on ports `0` and `2` keeps port `2` on channels `32-47` (C).
    - A file numbered from 1 on ports `1` and `2` plays on B and C (channels `16-47`).
    - Ports `0` and `15` give A and the second group's D (channels `112-127`).
    - Ports detected from track names keep their letter (`C01` is always C).
6. The file needs the channels up to the highest device port where a part can play: a port with notes, or a silent
   port with a part that a receive channel message (Rx or RX PORT) makes receive a channel with notes.
   The order of the messages doesn't matter for this.
7. On encountering a port event, switch the track to the specified port.
8. For voice and system exclusive messages, the port's device port decides the channel (part) the message reaches.
   Part messages resolve per group of 4 device ports, like a device with 4 ports does: GS block A (`40`) reaches
   the port's own parts, block B (`50`, and `51-5F` like it) the other port of the pair A/B and nothing from
   positions C and D, XG part numbers count from the group (`group * 64 + n`, `40-7F` reach nothing), and so do
   the XG variation and insertion part numbers. XG Rcv CHANNEL counts from the group too, `7F` is OFF and `40-7E`
   are ignored (the part keeps its channel).
9. Voice messages from a port above the file's channels are dropped. System exclusive messages still arrive there,
   so the global ones (resets, master settings) apply, and a reset received on any port resets the whole device.
10. External MIDI playback sends a silent port's global system exclusive messages (resets, master settings,
    system effects) on the lowest played port of the sender's group (else of the song), so a one-port song still
    reaches a single connected device. Part messages (GS, XG, the XG effect part numbers) and unrecognized messages
    keep their port, since their meaning depends on it.

### What follows Rx

Rx here means GS Rx. CHANNEL with CHANNEL MSG RX PORT, and XG RECEIVE CHANNEL NUMBER. They change which channel a part
receives, so a part can receive another channel than its own and several parts can receive the same one.

- The synthesizer: a voice message reaches every part that receives its channel.
- The sequencer's seek: it runs a state tracker that follows Rx like the synthesizer, so the values it keeps and sends
  reach the parts that receive the channel, for the synthesizer and for an external output.
- The MIDI state tracker (`MIDIStateTracker`, internal) follows the file part by part, Rx and RX PORT included.
- {@link BasicMIDI.usedParts} and {@link BasicMIDI.midiChannelCount} follow Rx (see item 6 above). A file without an
  Rx or RX PORT message gets the channels its notes are sent on.
- The RMIDI writer: when it corrects the banks and programs for the embedded bank, its trackers follow Rx and each
  correction goes where it reaches only that part.
- {@link BasicMIDI.modify}: it edits per part. A channel modification goes to the part at that channel, and the parts
  that receive the channel get the lead part's notes and their own difference as part messages. A lock on the receive
  channel is written as RX PORT, then Rx, and only works for the whole song (at tick 0).

What does not follow it:

- {@link BasicMIDI.playedDevicePorts} is the ports where a note is sent. Rx and RX PORT don't change it.
- External playback sends the messages as the file has them, the connected device applies Rx itself.
- The seek's state tracker follows the file only. It doesn't know the host's settings and locks (the synthesizer's
  locks, a locked receive channel included, and muted channels).

### Known limits

- Files that use the port event for something else address the wrong parts with XG part numbers, XG Rx or RX PORT
  (they would on hardware too): one port per track (with values above `127` those tracks share channels),
  an output number, a channel prefix, or ports numbered from 1 with XG part numbers.
- Two units are one synthesizer here: they share the resets, the system parameters and the effects.
- A file numbered from 1 leaves the first group's A empty.

### Example

- `FF 21 01 00` (Port `0`) - The first track will use channels `0-15`.
- `FF 21 01 01` (Port `1`) - The second track will use channels `16-31`.
