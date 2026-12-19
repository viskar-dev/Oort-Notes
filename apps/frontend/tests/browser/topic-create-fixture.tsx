import { createRoot } from 'react-dom/client';
import { TopicCreateForm } from '../../src/components/forms/TopicCreateForm/TopicCreateForm';

export function mountTopicCreateDialog() {
  const container = document.createElement('div');
  document.body.append(container);
  createRoot(container).render(
    <TopicCreateForm open onOpenChange={() => {}} onCreate={async () => {}} onImport={async () => {}} />,
  );
}
