-- Preserve existing layouts while letting every new topic choose its own.
ALTER TABLE topics ADD COLUMN canvas_type TEXT CHECK (canvas_type IN ('infinite', 'page', 'scroll'));
ALTER TABLE topics ADD COLUMN page_preset_id TEXT REFERENCES page_presets(id) ON DELETE SET NULL;
ALTER TABLE topics ADD COLUMN page_width INTEGER CHECK (page_width BETWEEN 200 AND 20000);
ALTER TABLE topics ADD COLUMN page_height INTEGER
  CHECK (page_height BETWEEN 200 AND 20000)
  CHECK (canvas_type IS NULL
      OR (canvas_type = 'page' AND page_width IS NOT NULL AND page_height IS NOT NULL)
      OR (canvas_type <> 'page' AND page_width IS NULL AND page_height IS NULL));

UPDATE topics SET (canvas_type, page_preset_id, page_width, page_height) =
  (SELECT canvas_type, page_preset_id, page_width, page_height
     FROM chapters WHERE chapters.id = topics.chapter_id);

-- A NULL layout is reserved for older archives and legacy chapter-only callers.
DROP VIEW v_topics;
CREATE VIEW v_topics AS
SELECT t.id, t.chapter_id, t.name, t.position, t.is_pinned, t.last_opened_at,
       t.created_at, t.updated_at AS last_edited_at, c.notebook_id,
       COALESCE(t.canvas_type, c.canvas_type) AS canvas_type,
       CASE WHEN t.canvas_type IS NULL THEN c.page_width ELSE t.page_width END AS page_width,
       CASE WHEN t.canvas_type IS NULL THEN c.page_height ELSE t.page_height END AS page_height,
       CASE WHEN COALESCE(t.canvas_type, c.canvas_type) = 'scroll' THEN c.scroll_width END AS scroll_width,
       c.background
FROM topics t
JOIN chapters c ON c.id = t.chapter_id AND c.deleted_at IS NULL
JOIN notebooks n ON n.id = c.notebook_id AND n.deleted_at IS NULL
WHERE t.deleted_at IS NULL;

PRAGMA user_version = 6;
