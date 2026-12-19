import { describe, expect, it, vi } from 'vitest';
import { prepareOortImport } from './oort-import';

vi.mock('@/lib/ipc', () => ({ api: {} }));

function archive(kind: string, format = 2) {
  return JSON.stringify({ app: 'oort-notes', kind, format, data: { [`${kind}s`]: [{ name: 'Physics' }] } });
}

describe('contextual Oort imports', () => {
  it.each(['notebook', 'chapter', 'topic'] as const)('previews a %s without modifying its archive', (kind) => {
    const text = archive(kind);
    expect(prepareOortImport(text, 'physics.OORT', kind)).toEqual({
      archive: text, filename: 'physics.OORT', preview: { kind, name: 'Physics' },
    });
  });

  it('accepts legacy notebook archives', () => {
    expect(prepareOortImport(archive('notebook', 1), 'legacy.oort', 'notebook').preview.name).toBe('Physics');
  });

  it('rejects a mismatched archive kind instead of silently importing elsewhere', () => {
    expect(() => prepareOortImport(archive('topic'), 'topic.oort', 'chapter')).toThrow('This file contains a topic. Choose a chapter .oort file.');
  });

  it('rejects invalid content and non-Oort files', () => {
    expect(() => prepareOortImport('invalid JSON', 'bad.oort', 'notebook')).toThrow();
    expect(() => prepareOortImport(archive('notebook'), 'notebook.json', 'notebook')).toThrow('Choose a .oort file.');
    expect(() => prepareOortImport(archive('notebook', 999), 'future.oort', 'notebook')).toThrow('Unsupported Oort format');
  });
});
