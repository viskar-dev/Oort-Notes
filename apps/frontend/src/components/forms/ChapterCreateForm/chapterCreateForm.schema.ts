import { z } from 'zod';

export const chapterCreateFormSchema = z
  .object({
    name: z.string().trim().min(1, 'A chapter needs a name.'),
    /** '' selects tldraw defaults. */
    uiPresetId: z.string(),
  });

export type ChapterCreateFormValues = z.infer<typeof chapterCreateFormSchema>;
