import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/ipc', () => ({ api: {} }));
import { previewShare } from './oort-share';

describe('Oort file detection', () => {
  it.each(['notebook', 'chapter', 'topic'] as const)('detects a %s from metadata', kind => {
    const text = JSON.stringify({ app: 'oort-notes', kind, format: 2, data: { [`${kind}s`]: [{ name: 'Physics' }] } });
    expect(previewShare(text)).toEqual({ kind, name: 'Physics' });
  });

  it('accepts legacy notebook files', () => {
    expect(previewShare(JSON.stringify({ app: 'oort-notes', kind: 'notebook', format: 1, data: { notebooks: [{ name: 'Legacy' }] } })).kind).toBe('notebook');
  });

  it.each([
    'null', '{}', 'invalid JSON',
    JSON.stringify({ app: 'other', kind: 'topic', format: 2 }),
    JSON.stringify({ app: 'oort-notes', kind: 'backup', format: 2 }),
    JSON.stringify({ app: 'oort-notes', kind: 'topic', format: 999 }),
    JSON.stringify({ app: 'oort-notes', kind: 'topic', format: 0 }),
    JSON.stringify({ app: 'oort-notes', kind: 'topic', format: 2, data: { topics: [] } }),
    JSON.stringify({ app: 'oort-notes', kind: 'topic', format: 2, data: { topics: [{ name: ' ' }] } }),
  ])('rejects invalid or unsupported archives: %s', text => {
    expect(() => previewShare(text)).toThrow();
  });
});
