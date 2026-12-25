ALTER TABLE conversations ADD COLUMN deleted_at TEXT; -- removed for good a while later, so it can be undone
ALTER TABLE messages ADD COLUMN state TEXT NOT NULL DEFAULT 'done' CHECK (state IN ('writing', 'done', 'stopped', 'failed'));
ALTER TABLE messages ADD COLUMN model TEXT;
ALTER TABLE messages ADD COLUMN ms INTEGER;
ALTER TABLE messages ADD COLUMN stop TEXT; -- why the model stopped: shared/llm.ts Stop
ALTER TABLE messages ADD COLUMN note TEXT; -- which model failed before this one took over
ALTER TABLE messages ADD COLUMN rating INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN cut TEXT; -- set when an edit or a retry replaced it; the same for all it replaced
