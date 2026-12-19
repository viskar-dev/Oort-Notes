import { Fragment, useState } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Message, MessageActions, MessageAction, MessageContent, MessageResponse } from '@/components/ai-elements/message';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '@/components/ai-elements/tool';
import { buildChatTranscript, type ChatToolPart } from '../chat-transcript';
import type { ConversationEvent } from '../ai-store';
import { useAiConfirmStore } from '../confirm-store';

export function AiChatTranscript({ events, busy, streamingText, streamingReasoning, stopping }: {
  events: ConversationEvent[];
  busy: boolean;
  streamingText: string;
  streamingReasoning: string;
  stopping: boolean;
}) {
  const turns = buildChatTranscript(events, busy);
  return turns.map((turn, index) => {
    const live = busy && index === turns.length - 1;
    const reasoning = [...turn.reasoning, ...(live && streamingReasoning ? [streamingReasoning] : [])].join('\n\n');
    const runningTool = turn.parts.some((part) => part.kind === 'tool' && part.state === 'input-available');
    const answer = turn.parts.filter((part) => part.kind === 'text').map((part) => 'text' in part ? part.text : '').join('\n\n');
    const waiting = live && !streamingText && !streamingReasoning && !runningTool;
    return <Fragment key={turn.key}>
      {turn.user !== undefined && <Message from="user">
        <MessageContent className="whitespace-pre-wrap px-3 py-2">{turn.user}</MessageContent>
      </Message>}
      <Message from="assistant" className="max-w-full">
        <MessageContent className="w-full gap-3 overflow-visible">
          {reasoning && <Reasoning isStreaming={live && !!streamingReasoning} className="mb-0" data-testid="ai-reasoning">
            <ReasoningTrigger getThinkingMessage={(streaming, duration) => streaming ? <Shimmer duration={1}>Thinking…</Shimmer> : duration ? `Thought for ${duration} seconds` : 'Reasoning summary'} />
            <ReasoningContent>{reasoning}</ReasoningContent>
          </Reasoning>}
          {turn.parts.map((part) => part.kind === 'tool'
            ? <AiToolEntry key={part.key} part={part} />
            : <MessageResponse key={part.key} className={part.kind === 'note' ? 'text-xs text-muted-foreground' : 'text-sm'}>{part.text}</MessageResponse>)}
          {live && streamingText && <MessageResponse className="text-sm" isAnimating>{streamingText}</MessageResponse>}
          {waiting && <div role="status" className="py-1 text-xs text-muted-foreground"><Shimmer>{stopping ? 'Stopping…' : 'Thinking…'}</Shimmer></div>}
        </MessageContent>
        {!live && answer && <MessageActions>
          <MessageAction label="Copy response" onClick={() => void copyResponse(answer)}><Copy className="size-3.5" /></MessageAction>
        </MessageActions>}
      </Message>
    </Fragment>;
  });
}

async function copyResponse(text: string) {
  try { await navigator.clipboard.writeText(text); toast.success('Response copied'); }
  catch { toast.error('Could not copy the response'); }
}

function AiToolEntry({ part }: { part: ChatToolPart }) {
  const [expanded, setExpanded] = useState(false);
  const [errorDismissed, setErrorDismissed] = useState(false);
  const failed = part.state === 'output-error';
  const open = failed && !errorDismissed ? true : expanded;
  const confirming = useAiConfirmStore((s) => !!s.request);
  const state = part.state === 'input-available' && part.name === 'delete_shapes' && confirming ? 'approval-requested' : part.state;
  return <Tool open={open} onOpenChange={(next) => {
    setExpanded(next);
    if (failed) setErrorDismissed(!next);
  }} className="mb-0 min-w-0" data-testid="ai-tool">
    <ToolHeader type="dynamic-tool" toolName={part.name} state={state} className="gap-2 p-2 [&>div]:min-w-0 [&>div]:flex-wrap [&>div]:gap-1.5" />
    <ToolContent className="space-y-3 p-2">
      {part.input !== undefined && <ToolInput input={part.input} />}
      {part.image && <img src={`data:image/png;base64,${part.image}`} alt="Canvas screenshot from tool" className="max-h-64 w-full rounded-md border border-line object-contain" />}
      <ToolOutput output={part.output} errorText={part.error} />
    </ToolContent>
  </Tool>;
}
