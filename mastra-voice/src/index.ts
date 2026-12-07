import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Agent } from '@mastra/core/agent';
import { DEFAULT_PYAI_BASE_URL, PyAIVoice } from './pyai-voice.js';

export function createPyAIVoiceAgent(voice: PyAIVoice): Agent {
  return new Agent({
    id: 'pyai-voice-assistant',
    name: 'PyAI Voice Assistant',
    instructions: 'You are a concise voice assistant. Answer in one or two spoken sentences.',
    model: 'openai/gpt-4o-mini',
    voice,
  });
}

async function main(): Promise<void> {
  const voice = new PyAIVoice({
    apiKey: process.env.PYAI_API_KEY,
    baseURL: process.env.PYAI_BASE_URL ?? DEFAULT_PYAI_BASE_URL,
    speaker: process.env.PYAI_VOICE ?? 'stock_dorit_en_us',
  });

  const agent = createPyAIVoiceAgent(voice);
  const text =
    process.argv[2] ?? 'Hello from Mastra and PyAI. Your voice workflow is ready.';
  const outPath = process.argv[3] ?? 'reply.wav';

  const audioStream = await agent.voice.speak(text);
  if (!audioStream) {
    throw new Error('Expected audio stream from PyAIVoice.speak()');
  }
  await pipeline(audioStream, createWriteStream(outPath));
  console.log(`[Speak] wrote ${outPath}`);

  const transcript = await agent.voice.listen(createReadStream(outPath), {
    filetype: 'wav',
    language: process.env.PYAI_LANGUAGE || undefined,
  });
  console.log(`[Hear]  ${transcript}`);
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
