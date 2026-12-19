import { createRoot } from 'react-dom/client';
import { NotebookCreateDialog } from '../../src/components/global/notebooks/NotebookCreateDialog';
import { ChapterCreateDialog } from '../../src/components/global/chapters/ChapterCreateDialog';
import { TopicCreateForm } from '../../src/components/forms/TopicCreateForm/TopicCreateForm';
import { api, type ShareKind } from '../../src/lib/ipc';

export function mountOortForm(kind: ShareKind) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const close = () => { root.unmount(); container.remove(); };
  if (kind === 'notebook') {
    root.render(<NotebookCreateDialog onClose={close}
      onCreate={async (input) => { await api.createNotebook(input.name, input.label, input.description); close(); }}
      onImport={async (archive, name) => { await api.importNotebook(archive, name); close(); }} />);
  } else if (kind === 'chapter') {
    root.render(<ChapterCreateDialog notebookId="notebook-destination" onCreated={close} onClose={close} />);
  } else {
    root.render(<TopicCreateForm open onOpenChange={(open) => { if (!open) close(); }}
      onCreate={async (name, layout) => { await api.createTopic('chapter-destination', name, undefined, layout); }}
      onImport={async (archive, name) => { await api.importShare(archive, 'chapter-destination', name); }} />);
  }
}
