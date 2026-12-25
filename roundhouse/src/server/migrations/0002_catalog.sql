-- A model's row is what was found about it (`found`, JSON) with what a person changed (`edits`, JSON) on top.
ALTER TABLE models ADD COLUMN found TEXT;
ALTER TABLE models ADD COLUMN edits TEXT NOT NULL DEFAULT '{}';
ALTER TABLE models ADD COLUMN long_price TEXT; -- JSON: prices for long prompts
ALTER TABLE models ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0; -- its provider stopped listing it
