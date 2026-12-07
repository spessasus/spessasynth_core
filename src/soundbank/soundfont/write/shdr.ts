import { IndexedByteArray } from "../../../utils/indexed_array";
import { writeBinaryStringIndexed } from "../../../utils/byte_functions/string";
import {
    writeDword,
    writeWord
} from "../../../utils/byte_functions/little_endian";
import { RIFFChunk } from "../../../utils/riff_chunk";
import { ROM_BIT_FLAG, SF3_BIT_FLAG } from "../read/samples";
import { SampleTypes } from "../../enums";
import type { BasicSoundBank } from "../../basic_soundbank/basic_soundbank";

import { sf2AllowsRate } from "../sf2_compatibility";
import type { ExtendedSF2Chunks, SampleAddress } from "./types";

export function getSHDR(
    bank: BasicSoundBank,
    addresses: SampleAddress[],
    isSFe: boolean,
    rf64: boolean
): ExtendedSF2Chunks {
    const sampleLength = 46;
    const shdrSize = sampleLength * (bank.samples.length + 1); // +1 because EOS
    const shdrData = new IndexedByteArray(shdrSize);
    // https://github.com/spessasus/soundfont-proposals/blob/main/extended_limits.md
    const xshdrData = new IndexedByteArray(shdrSize);
    for (const [index, sample] of bank.samples.entries()) {
        // Sample name
        writeBinaryStringIndexed(shdrData, sample.name.slice(0, 20), 20);
        writeBinaryStringIndexed(xshdrData, sample.name.slice(20), 20);
        const {
            start: dwStart,
            end: dwEnd,
            inBytes,
            length,
            silent
        } = addresses[index];
        writeDword(shdrData, dwStart);
        writeDword(shdrData, dwEnd);
        // SFe keeps the top 32 bits in xdta, other files don't go over 4 GB
        writeDword(xshdrData, Math.floor(dwStart / 0x1_00_00_00_00));
        writeDword(xshdrData, Math.floor(dwEnd / 0x1_00_00_00_00));
        // A loop point before the start can't be stored (SFe 4.0, section 9)
        let loopStart = Math.max(0, sample.loopStart);
        let loopEnd = Math.max(0, sample.loopEnd);
        let sampleRate = sample.sampleRate;
        if (silent) {
            // A silent sample is written as one point, and its loop would point past it.
            // In SF2 that plays the next sample, and SFe reads the point back as a real sample that keeps the loop
            loopStart = loopEnd = 0;
            // Its rate doesn't matter, but SF2 only allows 400 to 50000 Hz, and nothing is near a rate of 0
            if (!isSFe)
                sampleRate = sf2AllowsRate(sample)
                    ? Math.max(400, Math.min(50_000, sampleRate))
                    : 44_100;
        }
        // SFe and compressed SF3 samples keep the loop relative
        // https://github.com/FluidSynth/fluidsynth/wiki/SoundFont3Format
        if (!inBytes) {
            // Change it to absolute sample points
            loopStart += dwStart;
            loopEnd += dwStart;
        }
        // A point that doesn't fit stays past the end of the sample
        writeDword(shdrData, Math.min(0xff_ff_ff_ff, loopStart));
        writeDword(shdrData, Math.min(0xff_ff_ff_ff, loopEnd));
        // Sample rate
        writeDword(shdrData, sampleRate);
        // Pitch and correction
        shdrData[shdrData.currentIndex++] = sample.originalKey;
        shdrData[shdrData.currentIndex++] = sample.pitchCorrection;
        // Xshdr only has the length of SFe samples there (SFe 4.0, section 5.5).
        // A container written unchanged keeps its length, so it can have a few points less than that
        xshdrData.currentIndex += 8;
        writeDword(xshdrData, isSFe ? length : 0);
        xshdrData.currentIndex += 2;
        // Sample link
        const sampleLinkIndex = sample.linkedSample
            ? bank.samples.indexOf(sample.linkedSample)
            : 0;
        writeWord(shdrData, Math.max(0, sampleLinkIndex) & 0xff_ff);
        writeWord(xshdrData, Math.max(0, sampleLinkIndex) >> 16);
        // Sample type: compressed SF3 samples get the flag, SFe containers don't need it
        let type: number = sample.sampleType;
        // SFe has no ROM samples. They have no link, so they become mono
        if (isSFe && (type & ROM_BIT_FLAG) > 0) type = SampleTypes.monoSample;
        if (inBytes && !isSFe) {
            type |= SF3_BIT_FLAG;
        }
        writeWord(shdrData, type);
        xshdrData.currentIndex += 2;
    }

    // Write EOS and zero everything else.
    // The xdta terminal record stays all zeros (SFe 4.0, section 5.5)
    writeBinaryStringIndexed(shdrData, "EOS", sampleLength);
    const shdr = RIFFChunk.write("shdr", shdrData, rf64);
    const xshdr = RIFFChunk.write("shdr", xshdrData, rf64);
    return {
        pdta: shdr,
        xdta: xshdr
    };
}
