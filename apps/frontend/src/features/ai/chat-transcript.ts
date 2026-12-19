import type { ConversationEvent } from './ai-store';

export interface ChatToolPart {
  kind: 'tool';
  key: string;
  name: string;
  state: 'input-available' | 'output-available' | 'output-error';
  input?: unknown;
  output?: unknown;
  error?: string;
  image?: string;
}
export type ChatPart = ChatToolPart | { kind: 'text' | 'note'; key: string; text: string };
export interface ChatTurn {
  key: string;
  user?: string;
  reasoning: string[];
  parts: ChatPart[];
}

function outputOf(text: string): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

function imageFailure(output: unknown): string | undefined {
  if (!output || typeof output !== 'object' || !('status' in output) || output.status !== 'failed_or_cancelled') return;
  const results = 'results' in output && Array.isArray(output.results) ? output.results : [];
  const errors = results.flatMap((result: unknown) => result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? [result.error] : []);
  return errors.join('\n') || 'Image generation failed or was cancelled. No images were created.';
}

/** Adapt our native event transport to AI Elements' part/state model. Keep
 * each tool's start/result in ONE card, scoped to its user turn. Legacy events
 * without IDs remain separate rather than merging unrelated same-name calls. */
export function buildChatTranscript(events: ConversationEvent[], busy: boolean): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let turn: ChatTurn | undefined;
  for (const [index, event] of events.entries()) {
    if (event.kind === 'user') {
      turn = { key: `turn-${index}`, user: event.text, reasoning: [], parts: [] };
      turns.push(turn);
      continue;
    }
    if (!turn) {
      turn = { key: `turn-${index}`, reasoning: [], parts: [] };
      turns.push(turn);
    }
    if (event.role === 'reasoning') {
      if (event.text.trim()) turn.reasoning.push(event.text);
    } else if (event.role === 'tool') {
      const key = event.call_id ? `${turn.key}:tool:${event.call_id}` : `${turn.key}:tool-event:${index}`;
      const existing = turn.parts.find((part): part is ChatToolPart => part.kind === 'tool' && part.key === key);
      let state = event.state ?? (event.ok === null ? 'input-available' : event.ok ? 'output-available' : 'output-error');
      const output = outputOf(event.text);
      const failure = event.tool === 'generate_images' ? imageFailure(output) : undefined;
      if (failure) state = 'output-error';
      const part: ChatToolPart = {
        kind: 'tool', key, name: event.tool ?? 'Canvas tool', state,
        input: event.input ?? existing?.input,
        output: state === 'output-available' || failure ? output : undefined,
        error: state === 'output-error' ? (failure || event.text || 'Tool failed.') : undefined,
        image: event.image_base64 ?? undefined,
      };
      if (existing) Object.assign(existing, part);
      else turn.parts.push(part);
    } else if (event.text.trim()) {
      turn.parts.push({ kind: event.role === 'assistant' ? 'text' : 'note', key: `event-${index}`, text: event.text });
    }
  }
  // A transport failure/stop must never leave a historical tool labelled Running.
  for (const [index, item] of turns.entries()) {
    if (busy && index === turns.length - 1) continue;
    for (const part of item.parts) {
      if (part.kind === 'tool' && part.state === 'input-available') {
        part.state = 'output-error';
        part.error = 'Tool execution ended before a result was received.';
      }
    }
  }
  return turns;
}
