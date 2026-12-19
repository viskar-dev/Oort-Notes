# Image generation

## Configure

In **Settings → AI**, use the configuration button beside **Image generation**. Enable the feature, enter the full request URL and model, and store its separate API key. No request is made while saving settings. ChatGPT subscription credentials are never used for image generation.

Supported request formats:

| Adapter | Request | Required response |
| --- | --- | --- |
| OpenAI Images | `model`, `prompt`, `n: 1`, `size`, `output_format` | `data[0].b64_json` |
| OpenAI-compatible API | `model`, `prompt`, `n: 1`, `size`, `response_format: "b64_json"` | `data[0].b64_json` |

OpenAI's standard URL is `https://api.openai.com/v1/images/generations`. Custom URLs must implement the selected format; a chat-completions-compatible API is not necessarily an image-generation-compatible API. There is no universal request schema across all vendors.

Choose a size supported by the selected model, or **Provider default** to omit `size` entirely (some compatible platforms use different size fields). The OpenAI adapter supports configured PNG, JPEG or WebP output; compatible APIs determine the actual raster format. Only validated PNG/JPEG/WebP are accepted. Query-string credentials, custom authentication headers, URL-only image responses, asynchronous polling jobs and vendor-specific JSON formats are not supported by these adapters. They require a dedicated adapter, not a guessed URL mapping.

For example, xAI documents the same synchronous request/response contract: choose **OpenAI-compatible API**, `https://api.grok.com/v1/images/generations`, an available image model such as `grok-imagine-image-2.0`, and **Provider default** size. This is documentation-based compatibility, not a live account/access test. Vendor-specific aspect-ratio/resolution controls are not exposed by the common adapter.

HTTPS is required except for explicit loopback endpoints, which support local image servers. Authorization is optional Bearer authentication. The key is stored separately from chat credentials in the OS keychain and bound to its exact endpoint. It is never returned to the frontend, model or MCP client. Changing endpoints requires a new key when authenticated generation is enabled.

## Canvas and MCP tool

`generate_images` is available to both in-app chat providers and connected MCP clients through the shared registry. External MCP generation is off by default; enable **Allow external MCP clients** deliberately, as connected clients can spend provider credits.

Example tool arguments:

```json
{
  "images": [
    {
      "prompt": "A restrained editorial illustration of a distributed database, no lettering",
      "x": 40,
      "y": 120,
      "width": 320,
      "height": 240
    }
  ]
}
```

- Maximum five entries per invocation, enforced in Rust and frontend preflight. Each entry can have a different prompt.
- Call `get_canvas` first. Coordinates are canvas/world positions; width/height reserve display space, not provider output resolution.
- Preflight rejects view mode, overlapping entries, occupied or already-reserved content and finite-sheet overflow before paid requests. Space is rechecked immediately before each submission and insertion. Frames/groups may contain the artwork. Display rectangles require 40-unit page margins.
- A global two-request concurrency limit applies across batches. A batch sends one `n: 1` request per entry to accommodate providers/models with single-image restrictions.
- Animated placeholders appear while generation runs. Completed images fit their reserved rectangles without aspect-ratio distortion and become native image shapes/assets. Other successful images survive partial failures. Abandoned reservations expire after 15 minutes and are rejected before any subsequent submission.
- Tool results contain per-image status and IDs/geometry, never base64 artwork. Artwork is embedded in native assets and follows existing canvas snapshot/autosave/export behavior; it increases snapshot size.
- Stop prevents queued assistant requests from being submitted at subsequent boundaries. Already submitted requests are allowed to finish and may be billed. MCP calls are independent of the in-app Stop flag. Closing/switching a canvas clears its placeholders and prevents insertion into a different canvas.
- Network failures, provider errors and insertion failures are never retried automatically. Check billing and retry only failed items explicitly. An image generated after its target canvas closes cannot currently be recovered from a separate job gallery.

## Architecture

```text
Model / MCP → shared dispatch → images::generate_images
                              ├─ images::config → settings + protected credential
                              ├─ images::http → selected request-format adapter → HTTP
                              └─ internal canvas bridge → placeholders + native assets
```

The internal `image_generation` bridge transport is hidden from public tool discovery and rejected by public dispatch. Only the orchestrator supplies artwork to it. Neither model arguments nor MCP callers can override request URLs or credentials.

Provider responses have bounded transfer sizes, no redirects, 240-second request timeouts, raster decoding limits, and sanitized errors that do not echo response bodies or credential-bearing URLs. No live paid request is performed in tests.

To add another image platform, extend the adapter selection and implement its documented request/response mapping in `packages/core/src/ai/images/`. Keep shared validation, key storage, concurrency, canvas preflight and compact results outside the vendor mapping. Video, 3D and audio are not advertised as implemented capabilities.

## References

- [OpenAI Images generation API](https://developers.openai.com/api/reference/resources/images/methods/generate)
- [ChatGPT sign-in limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations.md)
- [xAI image generation and base64 output](https://docs.x.ai/developers/model-capabilities/images/generation)
