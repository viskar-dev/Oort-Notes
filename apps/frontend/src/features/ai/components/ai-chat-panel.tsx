import { useEffect, useState } from 'react';
import { Eraser, X, ExternalLink, ArrowUp, Square } from 'lucide-react';
import { Link } from 'react-router-dom';
import { aiIsReadOnly, useAiStore } from '../ai-store';
import { useAiConfirmStore } from '../confirm-store';
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from '@/components/ai-elements/conversation';
import { PromptInput, PromptInputBody, PromptInputFooter, PromptInputSubmit, PromptInputTextarea, PromptInputTools } from '@/components/ai-elements/prompt-input';
import { Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationRequest, ConfirmationTitle } from '@/components/ai-elements/confirmation';
import { AiChatTranscript } from './ai-chat-transcript';
import { OortMark } from './ai-mark';
import { aiGetProvider, chatgptOpenUsage, chatgptStatus } from '../chatgpt-ipc';

/** AI Elements presentation over the existing native Tauri agent transport.
 * A second useChat transport would duplicate requests and canvas tool calls. */
export function AiChatPanel() {
  const open = useAiStore((s) => s.open);
  return open ? <AiChatPanelContent /> : null;
}

function AiChatPanelContent() {
  const setOpen = useAiStore((s) => s.setOpen);
  const events = useAiStore((s) => s.events);
  const busy = useAiStore((s) => s.busy);
  const error = useAiStore((s) => s.error);
  const streamingText = useAiStore((s) => s.streamingText);
  const streamingReasoning = useAiStore((s) => s.streamingReasoning);
  const stopping = useAiStore((s) => s.stopRequested);
  const send = useAiStore((s) => s.send);
  const requestStop = useAiStore((s) => s.requestStop);
  const clear = useAiStore((s) => s.clear);
  const [usesChatgptPlan, setUsesChatgptPlan] = useState(false);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      const provider = await aiGetProvider();
      if (provider.provider !== 'chatgpt') { if (active) setUsesChatgptPlan(false); return; }
      const status = await chatgptStatus();
      if (active) setUsesChatgptPlan(status.accounts.some(account => account.id === status.active_id && account.connected && account.plan_enabled));
    })().catch(() => { if (active) setUsesChatgptPlan(false); });
    return () => { active = false; };
  }, []);

  const readOnly = aiIsReadOnly();
  const status = busy ? (streamingText || streamingReasoning ? 'streaming' : 'submitted') : error ? 'error' : 'ready';

  return (
    <section aria-label="AI assistant" data-testid="ai-chat-panel"
      className="pointer-events-auto absolute bottom-4 right-4 z-40 flex h-[520px] max-h-[calc(100%-2rem)] w-[380px] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false); }}>
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <OortMark />
        <span className="text-sm font-semibold text-ink">AI assistant</span>
        <span className="flex-1" />
        <button aria-label="Clear conversation" title="Clear conversation" disabled={busy} onClick={clear}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-raised hover:text-foreground disabled:opacity-40"><Eraser className="size-4" /></button>
        <Link to="/settings/ai" aria-label="AI settings" title="AI settings" className="rounded-md p-1.5 text-muted-foreground hover:bg-raised hover:text-foreground"><ExternalLink className="size-4" /></Link>
        <button aria-label="Close AI assistant" title="Close (Esc)" onClick={() => setOpen(false)} className="rounded-md p-1.5 text-muted-foreground hover:bg-raised hover:text-foreground"><X className="size-4" /></button>
      </header>
      <Conversation className="min-h-0" aria-label="AI conversation">
        <ConversationContent className="gap-4 px-3 py-3">
          {events.length === 0 && !busy && !error && <ConversationEmptyState
            className="py-8" icon={<OortMark size={24} />} title="Work on this canvas"
            description="Ask questions, create notes and diagrams, or edit selected content. I only work on the canvas you have open." />}
          <AiChatTranscript events={events} busy={busy} streamingText={streamingText} streamingReasoning={streamingReasoning} stopping={stopping} />
          {error && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">{error}</div>}
        </ConversationContent>
        <ConversationScrollButton aria-label="Scroll to latest message" />
      </Conversation>
      <footer className="shrink-0 border-t border-line p-2.5">
        <PromptInput maxFiles={0} onSubmit={({ text }) => {
          if (busy || readOnly || !text.trim()) return;
          setDraft('');
          return send(text);
        }}>
          <PromptInputBody>
            <PromptInputTextarea aria-label="Message AI assistant" value={draft} onChange={(event) => setDraft(event.target.value)}
              disabled={busy || readOnly} placeholder={readOnly ? 'Exit view mode to send a request' : 'Ask about this canvas…'}
              className="max-h-24 min-h-10 text-sm" />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools><span className="text-[10px] text-muted-foreground">{busy ? (stopping ? 'Stopping after the current operation…' : 'Working on this request…') : 'Enter to send · Shift+Enter for a new line'}</span></PromptInputTools>
            <PromptInputSubmit status={status} aria-label={busy ? 'Stop AI request' : 'Send message'}
              disabled={busy ? stopping : readOnly || !draft.trim()} onStop={requestStop}>
              {busy ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-4" />}
            </PromptInputSubmit>
          </PromptInputFooter>
        </PromptInput>
        {usesChatgptPlan && <div className="mt-1 flex items-center justify-center gap-2 text-[10px] text-muted-foreground"><span>Using ChatGPT plan</span><button className="underline" onClick={() => void chatgptOpenUsage().catch(() => undefined)}>Manage usage</button></div>}
      </footer>
    </section>
  );
}

/** Keep destructive approval visible even when the conversation is closed. */
export function AiConfirmCard() {
  const request = useAiConfirmStore((s) => s.request);
  const resolve = useAiConfirmStore((s) => s.resolve);
  if (!request) return null;
  return <div className="absolute inset-x-3 top-12 z-50">
    <Confirmation state="approval-requested" approval={{ id: 'canvas-delete-confirmation' }} className="border-line bg-raised p-4 shadow-xl">
      <ConfirmationRequest>
        <ConfirmationTitle><span className="font-semibold">{request.title}</span><p className="mt-1 text-xs text-muted-foreground">{request.detail}</p></ConfirmationTitle>
        <ConfirmationActions>
          <ConfirmationAction variant="outline" onClick={() => resolve(false)}>Cancel</ConfirmationAction>
          <ConfirmationAction variant="destructive" onClick={() => resolve(true)}>Delete</ConfirmationAction>
        </ConfirmationActions>
      </ConfirmationRequest>
    </Confirmation>
  </div>;
}
