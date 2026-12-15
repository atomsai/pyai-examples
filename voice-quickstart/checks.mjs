import { createHash } from "node:crypto";

export const script = "The blue train leaves on Friday.";
export const maxWavBytes = 1024 * 1024;
export class CheckError extends Error {}

// Check the buffered mono PCM16 format requested by this starter, not every WAV codec.
export function checkWav(b) {
  const tag = at => b.toString("latin1", at, at + 4);
  const invalid = () => { throw new CheckError("Expected a complete 24 kHz mono PCM16 WAV. Inspect the Speak response format."); };
  if (b.length < 44 || b.length > maxWavBytes || tag(0) !== "RIFF" ||
      b.readUInt32LE(4) !== b.length - 8 || tag(8) !== "WAVE") invalid();

  let format = false, data;
  for (let at = 12; at < b.length;) {
    if (at + 8 > b.length) invalid();
    const size = b.readUInt32LE(at + 4), start = at + 8;
    const next = start + size + (size % 2); // RIFF pads odd-length chunks.
    if (next > b.length) invalid();
    if (tag(at) === "fmt ") {
      if (format || size < 16 || b.readUInt16LE(start) !== 1 || b.readUInt16LE(start + 2) !== 1 ||
          b.readUInt32LE(start + 4) !== 24000 || b.readUInt32LE(start + 8) !== 48000 ||
          b.readUInt16LE(start + 12) !== 2 || b.readUInt16LE(start + 14) !== 16) invalid();
      format = true;
    } else if (tag(at) === "data") {
      if (!format || data || size % 2) invalid();
      data = b.subarray(start, start + size);
    }
    at = next;
  }
  if (!data) invalid();
  const seconds = data.length / 48000;
  if (seconds < 0.5 || seconds > 15) throw new CheckError("WAV duration outside this short script's 0.5 to 15 second range.");
  let positive = 0, negative = 0;
  for (let i = 0; i < data.length; i += 2) {
    const sample = data.readInt16LE(i);
    if (sample >= 128) positive++;
    if (sample <= -128) negative++;
  }
  // Require activity in both directions to reject silence, DC offsets and isolated clicks.
  if (Math.min(positive, negative) < data.length / 2 * 0.005) {
    throw new CheckError("WAV appears silent. Check the returned samples before using it.");
  }
  return { bytes: b.length, seconds, sample_rate: 24000, active_samples: positive + negative,
    sha256: createHash("sha256").update(b).digest("hex") };
}

export function checkTranscript(text) {
  const words = s => s.toLowerCase().replace(/[.,!?:;\s]+/g, " ").trim();
  if (typeof text !== "string" || words(text) !== words(script)) {
    throw new CheckError("Hear did not return all expected words in order. Compare the WAV with the fixed script.");
  }
  return words(text);
}
