# Contextual .oort imports

Notebook, chapter, and topic creation use the same form for creating and
importing. The import icon beside **Name** selects a `.oort` file. Selection
previews the file and fills the editable name; it does not import anything.
The primary action becomes **Import** only after a valid file is selected.

## Destination and settings

- Notebook form: accepts notebook archives (including legacy format 1).
- Chapter form: accepts chapter archives into the current notebook.
- Topic form: accepts topic archives into the currently selected chapter.
- Other archive kinds are rejected with a contextual error. No additional
  destination selector or separate import tab is needed.
- The edited, trimmed name is passed as the backend's root-name override.
  Archive content is not rewritten in the browser. Child names, canvas data,
  and imported settings remain intact, with fresh IDs assigned by the backend.
- Creation-only settings are hidden during import rather than exposing
  controls whose changes would not apply to the imported content.

Removing the file switches back to **Create** and retains the editable name
and the original creation settings. File errors can be dismissed. A failed
import keeps the file and name so the user can retry. Submit, file replacement,
and dialog dismissal are guarded while a file is loading or a save is pending.

## Ownership

- `src/lib/oort-import.ts`: extension, byte limit, archive preview, and kind
  validation; backend archive validation remains authoritative.
- `src/hooks/use-oort-import.ts`: shared web/native file selection, cancellation,
  async unmount guard, and selected-file state.
- `src/components/forms/OortImportControl/`: file picker icon, selected-file
  status, clear action, and inline file errors.
- The existing create-form hooks own submit behavior and server errors.
- The existing `importNotebook` / `importShare` APIs perform transactional imports.

## Regression coverage

```powershell
bun run --cwd apps/frontend test
bun run --cwd apps/frontend test:browser
```

Browser tests cover all three form contexts, renamed imports, explicit submit,
normal creation, mismatched files, returning to Create, retries, and a mocked
native picker cancellation/success path. No personal content or native picker
is used by these tests.
