# Canvas bookmark previews

Pasted URLs retain tldraw's embed detection and placement. Only its external
**URL asset handler** is replaced: browser `no-cors` responses cannot supply
cross-origin HTML metadata.

## Ownership

- `packages/core/src/bookmarks/`: shared service, HTML metadata parsing,
  network policy, image validation/resizing, and bounded TTL cache.
- `apps/desktop/src-tauri/src/bookmarks.rs`: `bookmark_unfurl` command.
- `apps/server/src/bookmarks.rs`: `POST /api/bookmarks/unfurl`, JSON `{ "url": "…" }`.
- `apps/frontend/src/features/canvas/bookmarks/`: tldraw asset integration.
- `apps/frontend/src/ipc/`: typed desktop/HTTP transport contract.

Metadata includes Open Graph, Twitter card, document title/description, icon,
and relative URL/base-element support. Fetching never executes page scripts.
Images and favicons are fetched server-side, decoded with resource limits,
resized to at most 600px/64px, and re-encoded as PNG data URLs. Saving these
with the asset avoids hotlink restrictions, tracking on every canvas render,
expired URLs, external file lifecycle management, and broken portable exports.
This trades some snapshot size for portability; images are capped at 512 KiB
after encoding. An unavailable image stays empty, never the HTML page URL.

## Security and resource bounds

- Only HTTP(S), ports 80/443, no URL credentials.
- Reject private, loopback, link-local, multicast, reserved, and special-use IPs.
  DNS answers must **all** be public; checked addresses are pinned to the HTTP
  client to prevent DNS rebinding. System proxies are disabled for this fetcher.
- Revalidate each redirect, including image redirects; at most four redirects.
- No cookies, browser credentials, or authorization headers are forwarded.
- 20-second total deadline, 4-second connect/8-second per-request deadlines;
  four concurrent unfurls. The deadline includes waiting for a permit.
- HTML: 2 MiB; source image: 4 MiB; source favicon: 256 KiB. Streamed body
  limits apply even without Content-Length. Only HTML/image MIME types qualify.
- Raster decoding: 8192px maximum dimensions, 96 MiB allocation limit (supports
  legitimate 4K social artwork); only one decode runs at a time. SVG,
  HTML, corrupt data and unsupported formats are rejected. CPU work runs off
  the async runtime; animated images become static previews.
- Cache: 16 entries, one-hour TTL, oldest-entry eviction; failed page requests
  are not cached. Frontend requests for the same URL are coalesced in flight.
- Pasted URLs are not logged by the preview service; query strings may be private.

As with the existing note-server routes, a publicly hosted deployment must
provide access control and per-client rate limiting at its ingress. Concurrency
limits are resource guards, not a substitute for deployment-level rate limits.

## Failure behavior

Offline/blocked pages still produce a clickable card. Missing or rejected
images produce a text-only card. JavaScript-only metadata and authenticated
pages are not supported. Older incomplete saved previews are refreshed once
per editor mount, including snapshots loaded asynchronously. This repairs the
SDK's webpage-as-image URLs and previously rejected large social images; healthy
cards and current-version text-only previews are left alone. Repairs also
recalculate the existing card's height so newly available images aren't clipped.
The refresh queue is bounded to two concurrent requests and stops on unmount;
deleted or edited assets are never overwritten by a late response.

## Opening a website

The card's URL and open-arrow button remain native, keyboard-accessible anchors.
On desktop, their clicks are routed through `open_external_url` to the system's
default browser instead of navigating the app webview. The command only accepts
HTTP(S) URLs without embedded credentials. In a web browser, normal new-tab
navigation is untouched. Clicking/dragging the rest of the card still selects
or moves it; Shift-click retains canvas multi-selection.

## Verification

```powershell
cargo test -p note-core bookmarks --lib
cargo test -p note-server --test bookmarks
# Optional end-to-end network smoke test (GitHub metadata, image, and favicon):
cargo test -p note-core bookmarks::tests::live_preview --lib -- --ignored
cargo test -p note-core bookmarks::tests::live_social_homepages --lib -- --ignored
bun run --cwd apps/frontend test
bun run --cwd apps/frontend test:browser
```
