import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { MastraVoice } from '@mastra/core/voice';
import { PyAIError, PyAIVoice } from '../dist/pyai-voice.js';
import { createPyAIVoiceAgent } from '../dist/index.js';

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

test('PyAIVoice extends MastraVoice and attaches to a Mastra Agent', () => {
  const voice = new PyAIVoice({ apiKey: 'pyai_test_fixture' });
  assert.ok(voice instanceof MastraVoice);
  const agent = createPyAIVoiceAgent(voice);
  assert.equal(agent.voice, voice);
});

test('getSpeakers calls GET /v1/voices and normalizes voice IDs', async () => {
  const seen = [];
  const voice = new PyAIVoice({
    apiKey: 'pyai_test_fixture',
    baseURL: 'https://api.pyai.com/v1/',
    fetch: async (url, init) => {
      seen.push({ url: String(url), method: init?.method, auth: new Headers(init?.headers).get('authorization') });
      return Response.json({
        voices: [
          { id: 'stock_dorit_en_us', name: 'Dorit', language: 'en-US' },
          { id: 'stock_emma_en_gb', name: 'Emma', language: 'en-GB' },
        ],
      });
    },
  });

  const speakers = await voice.getSpeakers();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.pyai.com/v1/voices');
  assert.equal(seen[0].auth, 'Bearer pyai_test_fixture');
  assert.deepEqual(speakers, [
    { voiceId: 'stock_dorit_en_us', name: 'Dorit', language: 'en-US' },
    { voiceId: 'stock_emma_en_gb', name: 'Emma', language: 'en-GB' },
  ]);
});

test('agent.voice.speak and agent.voice.listen execute end-to-end against mocked PyAI REST endpoints', async () => {
  const calls = [];
  const fakeWav = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
  const voice = new PyAIVoice({
    apiKey: 'pyai_test_mastra',
    speaker: 'stock_emma_en_gb',
    fetch: async (url, init) => {
      const target = String(url);
      if (target.endsWith('/audio/speech')) {
        calls.push({
          kind: 'speech',
          url: target,
          auth: new Headers(init?.headers).get('authorization'),
          body: JSON.parse(String(init?.body)),
        });
        return new Response(fakeWav, {
          status: 200,
          headers: { 'content-type': 'audio/wav' },
        });
      }
      if (target.endsWith('/audio/transcriptions')) {
        const form = init?.body;
        assert.ok(form instanceof FormData);
        const file = form.get('file');
        assert.ok(file instanceof File);
        calls.push({
          kind: 'transcriptions',
          url: target,
          auth: new Headers(init?.headers).get('authorization'),
          filename: file.name,
          model: form.get('model'),
          language: form.get('language'),
          smartFormat: form.get('smart_format'),
          numerals: form.get('numerals'),
          redact: form.get('redact'),
          bytes: Buffer.from(await file.arrayBuffer()),
        });
        return Response.json({ text: 'Hello from Mastra and PyAI.', model: 'pyai-hear' });
      }
      return new Response('Not Found', { status: 404 });
    },
  });

  const agent = createPyAIVoiceAgent(voice);

  const audioStream = await agent.voice.speak(
    Readable.from(['Hello from Mastra and PyAI.']),
    { responseFormat: 'wav', sampleRate: 24000, emotion: 'happy' },
  );
  const audioBytes = await streamToBuffer(audioStream);
  assert.deepEqual(audioBytes, fakeWav);

  const transcript = await agent.voice.listen(Readable.from([audioBytes]), {
    filetype: 'wav',
    language: 'en',
    smartFormat: true,
    numerals: true,
    redact: ['pii'],
  });
  assert.equal(transcript, 'Hello from Mastra and PyAI.');

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    kind: 'speech',
    url: 'https://api.pyai.com/v1/audio/speech',
    auth: 'Bearer pyai_test_mastra',
    body: {
      model: 'pyai-speak',
      input: 'Hello from Mastra and PyAI.',
      voice: 'stock_emma_en_gb',
      response_format: 'wav',
      sample_rate: 24000,
      emotion: 'happy',
      stream: false,
    },
  });
  assert.equal(calls[1].url, 'https://api.pyai.com/v1/audio/transcriptions');
  assert.equal(calls[1].model, 'pyai-hear');
  assert.equal(calls[1].language, 'en');
  assert.equal(calls[1].smartFormat, 'true');
  assert.equal(calls[1].numerals, 'true');
  assert.equal(calls[1].redact, 'pii');
  assert.deepEqual(calls[1].bytes, fakeWav);
});

test('401/429 API errors and missing API key surface structured errors without retries', async () => {
  const voice429 = new PyAIVoice({
    apiKey: 'pyai_test_err',
    fetch: async () =>
      new Response(
        JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Slow down' } }),
        { status: 429, headers: { 'retry-after': '3', 'content-type': 'application/json' } },
      ),
  });

  await assert.rejects(
    () => voice429.speak('Test'),
    (err) => {
      assert.ok(err instanceof PyAIError);
      assert.equal(err.statusCode, 429);
      assert.equal(err.code, 'rate_limit_exceeded');
      assert.equal(err.retryAfter, '3');
      return true;
    },
  );

  const prev = process.env.PYAI_API_KEY;
  delete process.env.PYAI_API_KEY;
  try {
    const missingKey = new PyAIVoice({
      fetch: async () => {
        throw new Error('fetch must not run without a key');
      },
    });
    await assert.rejects(() => missingKey.speak('Hello'), /PYAI_API_KEY is required/);
  } finally {
    if (prev !== undefined) process.env.PYAI_API_KEY = prev;
  }
});
