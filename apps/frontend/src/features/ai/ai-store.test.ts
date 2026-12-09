import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settleTurn, useAiStore } from './ai-store';

/** The store's turn loop is exercised against a scripted aiChat: transient
 *  failures must retry quietly (no error card, busy stays true between
 *  attempts), non-transient ones surface immediately, attempts that
 *  streamed tool events never retry (the canvas already ran them), and
 *  pressing Stop during a backoff sleep is a quiet stop. */
vi.mock('./ai-ipc', () => ({
  aiChat: vi.fn(),
  aiCancelTurn: vi.fn(async () => false),
  listenAiTurnEvents: vi.fn(async () => () => undefined),
  listenAiTextDeltas: vi.fn(async () => () => undefined),
}));

const { aiChat, listenAiTextDeltas, listenAiTurnEvents } = await import('./ai-ipc');
const chatMock = vi.mocked(aiChat);

const reply = [{ role: 'assistant', text: 'done', tool: null, ok: null, image_base64: null }];
const transient = async () => {
  throw new Error('model request failed: HTTP 502 Bad Gateway: upstream died');
};

beforeEach(() => {
  chatMock.mockReset();
  useAiStore.setState({ events: [], busy: false, error: null, stopRequested: false, streamingText: '', streamingReasoning: '', streamingResponseId: null });
});

describe('quiet internal retry', () => {
  it('keeps user prompts and prior turns when final events were not streamed', () => {
    const history = [
      { kind: 'user' as const, text: 'previous' },
      { kind: 'agent' as const, ...reply[0] },
      { kind: 'user' as const, text: 'current' },
    ];
    expect(settleTurn(history, [...reply, ...reply]).slice(0, 3)).toEqual(history);
  });
  it('streams native ChatGPT text separately without adding partial transcript events', async () => {
    let delta: ((event: { response_id: string; delta: string; reset: boolean }) => void) | undefined;
    vi.mocked(listenAiTextDeltas).mockImplementationOnce(async handler => { delta = handler; return () => {}; });
    chatMock.mockImplementationOnce(async () => {
      delta?.({ response_id: 'response-1', delta: '', reset: true });
      delta?.({ response_id: 'response-1', delta: 'Hello', reset: false });
      delta?.({ response_id: 'older-response', delta: ' stale', reset: false });
      expect(useAiStore.getState().streamingText).toBe('Hello');
      expect(useAiStore.getState().events).toHaveLength(1);
      return reply;
    });
    await useAiStore.getState().send('hi');
    expect(useAiStore.getState().streamingText).toBe('');
    expect(useAiStore.getState().streamingResponseId).toBeNull();
    expect(useAiStore.getState().events[0]).toEqual({ kind: 'user', text: 'hi' });
  });
  it('retries transient failures silently and settles on success', async () => {
    chatMock
      .mockImplementationOnce(transient)
      .mockImplementationOnce(transient)
      .mockResolvedValueOnce(reply);

    await useAiStore.getState().send('hi');
    expect(chatMock).toHaveBeenCalledTimes(3);
    const state = useAiStore.getState();
    expect(state.error).toBeNull(); // the user never saw a failure
    expect(state.busy).toBe(false);
    const last = state.events[state.events.length - 1]!;
    expect(last).toMatchObject({ kind: 'agent', role: 'assistant', text: 'done' });
  });

  it('surfaces non-transient failures after a single attempt', async () => {
    chatMock.mockRejectedValueOnce(new Error('no API key set — add one in AI settings first'));
    await useAiStore.getState().send('hi');
    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(useAiStore.getState().error).toContain('no API key');
  });

  it('never retries an attempt that already streamed tool events', async () => {
    chatMock.mockImplementationOnce(async () => {
      // push a streamed agent event into the transcript mid-attempt
      useAiStore.setState({
        events: [
          { kind: 'user', text: 'hi' },
          { kind: 'agent', role: 'tool', text: 'create_shapes', tool: 'create_shapes', ok: true, image_base64: null },
        ],
      });
      throw new Error('model request failed: HTTP 502: upstream died');
    });

    await useAiStore.getState().send('hi');
    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(useAiStore.getState().error).toContain('502');
  });

  it('treats Stop pressed during a backoff sleep as a quiet stop', async () => {
    chatMock.mockImplementation(transient); // fails forever — the only way
    // Stop arrives while the first backoff sleep is pending
    chatMock.mockImplementationOnce(async () => {
      useAiStore.getState().requestStop();
      throw new Error('model request failed: HTTP 502: upstream died');
    });

    await useAiStore.getState().send('hi');
    const state = useAiStore.getState();
    expect(state.busy).toBe(false);
    expect(state.error).toBeNull();
    // no retry spawned a second request after the stop
    expect(chatMock).toHaveBeenCalledTimes(1);
  });

  it('streams public reasoning independently of assistant text', async () => {
    vi.mocked(listenAiTextDeltas).mockImplementationOnce(async (delta) => {
      chatMock.mockImplementationOnce(async () => {
        delta({ response_id: 'r', delta: '', reset: true });
        delta({ response_id: 'r', delta: 'Provider summary', reset: false, reasoning: true });
        delta({ response_id: 'r', delta: 'Answer', reset: false });
        expect(useAiStore.getState().streamingReasoning).toBe('Provider summary');
        expect(useAiStore.getState().streamingText).toBe('Answer');
        return reply;
      });
      return () => {};
    });
    await useAiStore.getState().send('Explain');
    expect(useAiStore.getState().streamingReasoning).toBe('');
  });

  it('settles the busy indicator even if event subscription fails', async () => {
    vi.mocked(listenAiTurnEvents).mockRejectedValueOnce(new Error('event subscription failed'));
    await useAiStore.getState().send('Hi');
    expect(useAiStore.getState().busy).toBe(false);
    expect(useAiStore.getState().error).toContain('event subscription failed');
    expect(chatMock).not.toHaveBeenCalled();
  });
});
