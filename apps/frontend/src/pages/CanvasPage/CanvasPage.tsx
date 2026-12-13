import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import 'tldraw/tldraw.css';
import { RouteError } from '@/pages/route-error';
import { CanvasShell } from './CanvasShell';
import { useChapterLoader } from '@/hooks/canvas/use-chapter-loader';

/** Open the requested topic (or the chapter's first topic) and its canvas. */
export function CanvasPage() {
  const { chapterId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { loaded, error } = useChapterLoader(chapterId);

  if (error) {
    return (
      <RouteError
        title="Chapter not found"
        message={error}
        onBack={() => navigate('/')}
        backLabel="Back to notebooks"
      />
    );
  }
  if (!loaded || loaded.chapter.id !== chapterId) {
    return <div className="flex h-screen items-center justify-center text-muted-foreground">Loading…</div>;
  }
  const requested = searchParams.get('topic');
  const topic = requested ? loaded.topics.find((entry) => entry.id === requested) : loaded.topics[0];
  if (!topic) {
    return (
      <RouteError
        title={requested ? 'Topic not found' : 'No topics yet'}
        message={requested ? 'This topic is no longer available in this chapter.' : 'Create a topic to choose a canvas type.'}
        onBack={() => navigate(`/notebooks/${loaded.notebook.id}?chapter=${loaded.chapter.id}`)}
        backLabel="Back to topics"
      />
    );
  }
  return <CanvasShell key={topic.id} notebook={loaded.notebook} chapter={loaded.chapter} topic={topic} topics={loaded.topics} />;
}
