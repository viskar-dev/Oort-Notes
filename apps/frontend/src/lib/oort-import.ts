import { OORT_MAX_BYTES, previewShare, type SharePreview } from './oort-share';
import type { ShareKind } from '@/lib/ipc';

export interface OortImportSelection {
  archive: string;
  filename: string;
  preview: SharePreview;
}

/** Preview only. The backend remains responsible for full archive validation
 * and the transactional import; selecting a file never writes any content. */
export function prepareOortImport(archive: string, filename: string, kind: ShareKind): OortImportSelection {
  if (!filename.toLowerCase().endsWith('.oort')) throw new Error('Choose a .oort file.');
  if (new TextEncoder().encode(archive).byteLength > OORT_MAX_BYTES) {
    throw new Error('This .oort file is larger than 64 MB.');
  }
  const preview = previewShare(archive);
  if (preview.kind !== kind) {
    throw new Error(`This file contains a ${preview.kind}. Choose a ${kind} .oort file.`);
  }
  return { archive, filename, preview };
}
