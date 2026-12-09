import { describe, expect, it } from 'vitest';
import { buildChatTranscript } from './chat-transcript';
import type { ConversationEvent } from './ai-store';

function tool(call_id: string, ok: boolean | null, text = ''): Extract<ConversationEvent, { kind: 'agent' }> {
  return { kind: 'agent', role: 'tool', tool: 'create_shapes', call_id, text, ok, image_base64: null };
}

describe('native events to AI Elements parts', () => {
  it('updates one tool card with its result and retains input parameters', () => {
    const rows = buildChatTranscript([
      { kind: 'user', text: 'Draw' },
      { ...tool('call-1', null), input: { color: 'red' } },
      tool('call-1', true, '{"created":2}'),
    ], false);
    expect(rows[0].parts).toHaveLength(1);
    expect(rows[0].parts[0]).toMatchObject({ kind: 'tool', state: 'output-available', input: { color: 'red' }, output: { created: 2 } });
  });

  it('scopes IDs to turns and does not merge legacy same-name tool calls', () => {
    const rows = buildChatTranscript([
      { kind: 'user', text: 'First' }, tool('same-id', true),
      { kind: 'user', text: 'Second' }, tool('same-id', true),
      { kind: 'agent', role: 'tool', tool: 'create_shapes', text: 'one', ok: true, image_base64: null },
      { kind: 'agent', role: 'tool', tool: 'create_shapes', text: 'two', ok: true, image_base64: null },
    ], false);
    expect(rows[1].parts).toHaveLength(3);
    expect(rows[0].parts[0].key).not.toBe(rows[1].parts[0].key);
  });

  it('does not leave tools running after a turn fails or stops', () => {
    expect(buildChatTranscript([tool('pending', null)], true)[0].parts[0]).toMatchObject({ state: 'input-available' });
    expect(buildChatTranscript([tool('pending', null)], false)[0].parts[0]).toMatchObject({ state: 'output-error', error: expect.stringContaining('before a result') });
  });

  it('keeps real reasoning separate from system notes and assistant answers', () => {
    const rows = buildChatTranscript([
      { kind: 'user', text: 'Explain' },
      { kind: 'agent', role: 'reasoning', text: 'Provider summary', tool: null, ok: null, image_base64: null },
      { kind: 'agent', role: 'system', text: 'Turn cancelled', tool: null, ok: null, image_base64: null },
      { kind: 'agent', role: 'assistant', text: 'Answer', tool: null, ok: null, image_base64: null },
    ], false);
    expect(rows[0].reasoning).toEqual(['Provider summary']);
    expect(rows[0].parts.map((part) => part.kind)).toEqual(['note', 'text']);
  });

  it('shows an image task that produced zero images as an error, not Completed', () => {
    const event = { ...tool('image-1', true, JSON.stringify({ status: 'failed_or_cancelled', completed: 0,
      results: [{ status: 'failed', error: 'HTTP 400: invalid image parameter' }] })), tool: 'generate_images' };
    expect(buildChatTranscript([event], false)[0].parts[0]).toMatchObject({
      state: 'output-error', error: 'HTTP 400: invalid image parameter', output: { completed: 0 },
    });
  });
});
