import { Readable } from 'node:stream';
import { MastraVoice } from '@mastra/core/voice';

export const DEFAULT_PYAI_BASE_URL = 'https://api.pyai.com/v1';

export type PyAISpeechFormat =
  | 'wav'
  | 'mp3'
  | 'opus'
  | 'aac'
  | 'flac'
  | 'pcm'
  | 'g711_ulaw'
  | 'g711_alaw';

export type PyAISpeechEmotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'fearful'
  | 'surprised';

export interface PyAIVoiceOptions {
  apiKey?: string;
  baseURL?: string;
  speaker?: string;
  speechModel?: string;
  listeningModel?: string;
  fetch?: typeof fetch;
}

export interface PyAISpeakOptions {
  speaker?: string;
  responseFormat?: PyAISpeechFormat;
  sampleRate?: number;
  emotion?: PyAISpeechEmotion;
  stream?: boolean;
}

export interface PyAIListenOptions {
  language?: string;
  filetype?: string;
  contentType?: string;
  smartFormat?: boolean;
  numerals?: boolean;
  redact?: string | string[];
}

export interface PyAISpeaker {
  voiceId: string;
  name?: string;
  language?: string;
}

export class PyAIError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly retryAfter?: string;

  constructor(
    statusCode: number,
    message: string,
    opts?: { code?: string; retryAfter?: string },
  ) {
    super(message);
    this.name = 'PyAIError';
    this.statusCode = statusCode;
    this.code = opts?.code;
    this.retryAfter = opts?.retryAfter;
  }
}

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function parseError(response: Response): Promise<PyAIError> {
  const text = await response.text().catch(() => '');
  const retryAfter = response.headers.get('retry-after') ?? undefined;
  let code: string | undefined;
  let message = `PyAI API error (${response.status})`;
  if (text) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      const err = data.error as Record<string, unknown> | undefined;
      if (err && typeof err.message === 'string' && err.message.trim()) {
        message = err.message.trim();
        if (typeof err.code === 'string') code = err.code;
      } else if (typeof data.detail === 'string' && data.detail.trim()) {
        message = data.detail.trim();
      }
    } catch {
      message = `${message}: ${text.trim().slice(0, 200)}`;
    }
  }
  return new PyAIError(response.status, message, { code, retryAfter });
}

export class PyAIVoice extends MastraVoice {
  private readonly apiKey?: string;
  private readonly baseURL: string;
  private readonly speechModelName: string;
  private readonly listeningModelName: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: PyAIVoiceOptions = {}) {
    super({
      speaker: options.speaker ?? 'stock_dorit_en_us',
      speechModel: { name: options.speechModel ?? 'pyai-speak' },
      listeningModel: { name: options.listeningModel ?? 'pyai-hear' },
    });
    this.apiKey = options.apiKey;
    this.baseURL = (options.baseURL ?? DEFAULT_PYAI_BASE_URL).replace(/\/+$/, '');
    this.speechModelName = options.speechModel ?? 'pyai-speak';
    this.listeningModelName = options.listeningModel ?? 'pyai-hear';
    this.fetchImpl = options.fetch ?? globalThis.fetch;
  }

  private resolveKey(): string {
    const key = (this.apiKey ?? process.env.PYAI_API_KEY ?? '').trim();
    if (!key) {
      throw new Error(
        'PYAI_API_KEY is required. Pass apiKey to new PyAIVoice({ apiKey }) or set PYAI_API_KEY.',
      );
    }
    return key;
  }

  async getSpeakers(): Promise<PyAISpeaker[]> {
    const response = await this.fetchImpl(`${this.baseURL}/voices`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.resolveKey()}`,
      },
    });
    if (!response.ok) {
      throw await parseError(response);
    }
    const payload = (await response.json()) as {
      voices?: Array<{ id?: string; voice_id?: string; name?: string; language?: string }>;
      data?: Array<{ id?: string; voice_id?: string; name?: string; language?: string }>;
    };
    const items = payload.voices ?? payload.data ?? [];
    return items
      .map((item) => ({
        voiceId: String(item.id ?? item.voice_id ?? ''),
        ...(item.name ? { name: item.name } : {}),
        ...(item.language ? { language: item.language } : {}),
      }))
      .filter((item) => item.voiceId.length > 0);
  }

  async speak(
    input: string | NodeJS.ReadableStream,
    options: PyAISpeakOptions = {},
  ): Promise<NodeJS.ReadableStream> {
    const text =
      typeof input === 'string'
        ? input
        : (await readStreamToBuffer(input)).toString('utf8');

    const body: Record<string, unknown> = {
      model: this.speechModelName,
      input: text,
      voice: options.speaker ?? this.speaker ?? 'stock_dorit_en_us',
      response_format: options.responseFormat ?? 'wav',
      stream: options.stream ?? false,
    };
    if (options.sampleRate !== undefined) body.sample_rate = options.sampleRate;
    if (options.emotion !== undefined) body.emotion = options.emotion;

    const response = await this.fetchImpl(`${this.baseURL}/audio/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.resolveKey()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw await parseError(response);
    }

    const audio = Buffer.from(await response.arrayBuffer());
    return Readable.from([audio]);
  }

  async listen(
    audioStream: NodeJS.ReadableStream,
    options: PyAIListenOptions = {},
  ): Promise<string> {
    const audioBuffer = await readStreamToBuffer(audioStream);
    const ext = (options.filetype ?? 'wav').replace(/^\./, '');
    const contentType = options.contentType ?? (ext === 'mp3' ? 'audio/mpeg' : `audio/${ext}`);

    const form = new FormData();
    form.set(
      'file',
      new Blob([new Uint8Array(audioBuffer)], { type: contentType }),
      `input.${ext}`,
    );
    form.set('model', this.listeningModelName);
    form.set('response_format', 'json');
    if (options.language) form.set('language', options.language);
    if (options.smartFormat !== undefined) {
      form.set('smart_format', String(options.smartFormat));
    }
    if (options.numerals !== undefined) {
      form.set('numerals', String(options.numerals));
    }
    if (options.redact !== undefined) {
      form.set(
        'redact',
        Array.isArray(options.redact) ? options.redact.join(',') : options.redact,
      );
    }

    const response = await this.fetchImpl(`${this.baseURL}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.resolveKey()}`,
      },
      body: form,
    });
    if (!response.ok) {
      throw await parseError(response);
    }

    const data = (await response.json()) as { text?: string };
    return typeof data.text === 'string' ? data.text : '';
  }
}
