// Pure protobuf Packet codec and PCM16 sample-rate conversion for Cloudflare
// Realtime SFU's WebSocket adapter:
//   message Packet {
//     uint32 sequenceNumber = 1;
//     uint32 timestamp = 2;
//     bytes payload = 5;
//   }
// Audio on Cloudflare's WebSocket adapter is signed 16-bit little-endian PCM
// at 48 kHz stereo (interleaved L, R). PyAI Omni accepts 16 kHz mono PCM16
// input and emits 24 kHz mono PCM16 output (exact integer ratios: 3:1 down,
// 2:1 up). Serialized adapter messages must stay within 32 KB.

export const CF_SAMPLE_RATE = 48_000;
export const CF_CHANNELS = 2;
export const OMNI_IN_RATE = 16_000;
export const OMNI_OUT_RATE = 24_000;
export const MAX_ADAPTER_MESSAGE_BYTES = 32_768;
// 20 ms of 48 kHz stereo PCM16 = 960 frames * 2 channels * 2 bytes = 3,840 bytes.
export const CF_CHUNK_BYTES = 3_840;

function writeVarint(value, out) {
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
}

function readVarint(bytes, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const b = bytes[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
    if (shift > 35) throw new Error("protobuf_varint_overflow");
  }
  throw new Error("protobuf_truncated_varint");
}

/** Encode a Cloudflare WebSocket adapter Packet message. */
export function encodePacket({ sequenceNumber = 0, timestamp = 0, payload }) {
  const data = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const header = [];
  if (sequenceNumber !== 0) {
    header.push(0x08); // field 1, varint
    writeVarint(sequenceNumber, header);
  }
  if (timestamp !== 0) {
    header.push(0x10); // field 2, varint
    writeVarint(timestamp, header);
  }
  header.push(0x2a); // field 5, length-delimited
  writeVarint(data.byteLength, header);

  const total = header.length + data.byteLength;
  if (total > MAX_ADAPTER_MESSAGE_BYTES) {
    throw new Error(`adapter_packet_too_large:${total}`);
  }
  const out = new Uint8Array(total);
  out.set(header, 0);
  out.set(data, header.length);
  return out;
}

/** Decode a Cloudflare WebSocket adapter Packet message. */
export function decodePacket(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let sequenceNumber = 0;
  let timestamp = 0;
  let payload = new Uint8Array(0);
  let pos = 0;

  while (pos < bytes.length) {
    const tagRead = readVarint(bytes, pos);
    pos = tagRead.next;
    const field = tagRead.value >>> 3;
    const wire = tagRead.value & 0x07;

    if (wire === 0) {
      const valRead = readVarint(bytes, pos);
      pos = valRead.next;
      if (field === 1) sequenceNumber = valRead.value;
      else if (field === 2) timestamp = valRead.value;
    } else if (wire === 2) {
      const lenRead = readVarint(bytes, pos);
      pos = lenRead.next;
      const end = pos + lenRead.value;
      if (end > bytes.length) throw new Error("protobuf_truncated_bytes");
      if (field === 5) payload = bytes.slice(pos, end);
      pos = end;
    } else if (wire === 5) {
      pos += 4;
      if (pos > bytes.length) throw new Error("protobuf_truncated_fixed32");
    } else if (wire === 1) {
      pos += 8;
      if (pos > bytes.length) throw new Error("protobuf_truncated_fixed64");
    } else {
      throw new Error(`protobuf_unsupported_wire_type:${wire}`);
    }
  }

  return { sequenceNumber, timestamp, payload };
}

/**
 * Downmix and decimate 48 kHz stereo PCM16 (interleaved) to 16 kHz mono PCM16.
 * Uses a 3-frame box filter (exact 3:1 integer ratio) to reduce aliasing.
 */
export function cfStereo48kToOmniMono16k(pcmBytes) {
  const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes);
  const frameBytes = CF_CHANNELS * 2; // 4 bytes per stereo frame
  const stereoFrames = Math.floor(bytes.byteLength / frameBytes);
  const outSamples = Math.floor(stereoFrames / 3);
  if (outSamples <= 0) return new Uint8Array(0);

  const src = new DataView(bytes.buffer, bytes.byteOffset, stereoFrames * frameBytes);
  const out = new Uint8Array(outSamples * 2);
  const dst = new DataView(out.buffer);

  for (let i = 0; i < outSamples; i++) {
    let sum = 0;
    const base = i * 3;
    for (let k = 0; k < 3; k++) {
      const off = (base + k) * frameBytes;
      const left = src.getInt16(off, true);
      const right = src.getInt16(off + 2, true);
      sum += (left + right) * 0.5;
    }
    const sample = Math.max(-32768, Math.min(32767, Math.round(sum / 3)));
    dst.setInt16(i * 2, sample, true);
  }
  return out;
}

/**
 * Upsample 24 kHz mono PCM16 to 48 kHz stereo PCM16 (exact 2:1 integer ratio)
 * using linear interpolation between adjacent samples.
 */
export function omniMono24kToCfStereo48k(pcmBytes) {
  const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes);
  const samples = Math.floor(bytes.byteLength / 2);
  if (samples <= 0) return new Uint8Array(0);

  const src = new DataView(bytes.buffer, bytes.byteOffset, samples * 2);
  const out = new Uint8Array(samples * 2 * CF_CHANNELS * 2); // 8 bytes per input sample
  const dst = new DataView(out.buffer);

  for (let i = 0; i < samples; i++) {
    const s0 = src.getInt16(i * 2, true);
    const s1 = i + 1 < samples ? src.getInt16((i + 1) * 2, true) : s0;
    const mid = Math.round((s0 + s1) * 0.5);
    const off = i * 8;
    dst.setInt16(off, s0, true);
    dst.setInt16(off + 2, s0, true);
    dst.setInt16(off + 4, mid, true);
    dst.setInt16(off + 6, mid, true);
  }
  return out;
}

/** Split 48 kHz stereo PCM16 into frame-aligned chunks well under 32 KB. */
export function chunkStereoPcm(pcmBytes, maxBytes = CF_CHUNK_BYTES) {
  const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes);
  const aligned = maxBytes - (maxBytes % 4);
  if (aligned <= 0) throw new Error("chunk_size_must_be_at_least_4");
  const chunks = [];
  for (let off = 0; off < bytes.byteLength; off += aligned) {
    const end = Math.min(off + aligned, bytes.byteLength);
    chunks.push(bytes.slice(off, end));
  }
  return chunks;
}
