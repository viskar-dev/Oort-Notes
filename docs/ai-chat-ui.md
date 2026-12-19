# Canvas AI progress and AI Elements

## UI ownership

- `use-camera-tick.ts` waits for the asynchronously loaded editor before
  subscribing to camera/instance changes. Repaints are frame-coalesced; resize
  and scroll also update viewport coordinates.
- `AiGhostLayer` renders viewport-coordinate overlays through a body portal,
  avoiding transformed ancestor offsets. Image ghosts retain their original
  page-space rectangle and page ID and are hidden on other pages.
- The canvas prompt snapshots its submitted anchor. An open prompt cannot be
  recaptured by another context menu. Working indicators are not viewport-clamped
  while panning, so they move with their original canvas location.
- An image ghost has an explicit `purpose: 'image'`; it is the image-generation
  indicator. The circular prompt indicator and generic busy pill are absent
  while image placeholders exist. Other transient ghosts clear at turn end.

## Chat integration

The existing Tauri agent transport remains the single source of truth. No
second `useChat` request loop is introduced. Native events are adapted by
`chat-transcript.ts` to the AI Elements part/state conventions:

- `Conversation`, `ConversationContent`, and `ConversationScrollButton` retain
  scroll position when the user reads older content instead of forcing every
  update to the bottom.
- `Message`, `MessageContent`, `MessageResponse`, and `MessageActions` render
  streamed Markdown and let users copy a completed answer.
- `Reasoning` displays only provider-returned public reasoning/summary text,
  consolidating parts for a user turn. No thinking text is invented and no
  encrypted ChatGPT reasoning is exposed. Providers that don't return reasoning
  get a plain waiting status, not a fabricated reasoning transcript.
- `Tool` shows real start/result states, inputs, results, errors, screenshots,
  and local destructive-action approval status. A tool call ID updates one card
  rather than appending duplicate start/end entries. Old events without IDs are
  still readable. Incomplete tools become interrupted on settlement, not stuck
  in Running. Zero-image generation results are displayed as failed tasks.
- `PromptInput` supplies the textarea and submit/stop behavior. Unsupported file
  attachments are disabled. Static branding does not spin alongside progress.
- `Confirmation` preserves the existing destructive-action gate, visible even
  when chat is closed.

Tool inputs are bounded for UI display. Events are subscribed before the turn
starts, reconciled against the final transcript, and ignored after their owning
turn settles. Subscription and teardown failures cannot strand the busy state.

## Image provider failures

Image requests are never retried automatically. A non-success response reads
at most 16 KiB of structured error JSON; only bounded, sanitized error message,
code, parameter, and request ID are returned. Keys, authorization values, prompts,
provider URLs, arbitrary HTML and unstructured response bodies are not echoed.
HTTP 400 is not treated as evidence of a billing problem: it can indicate a
parameter, model-access, moderation, or other request-validation failure.

OpenAI's adapter does not send the legacy `response_format` field. Small legacy
256/512 image sizes are excluded for that adapter, and using the compatible
adapter against `api.openai.com` is rejected before a paid request.

## References

- https://ai-sdk.dev/elements/components/conversation
- https://ai-sdk.dev/elements/components/message
- https://ai-sdk.dev/elements/components/reasoning
- https://ai-sdk.dev/elements/components/tool
- https://ai-sdk.dev/elements/components/prompt-input
- https://platform.openai.com/docs/api-reference/images/create

Browser tests use isolated editors and mocked turn/provider boundaries. Rust
integration tests use local HTTP/SSE servers; they never bill a real provider.
