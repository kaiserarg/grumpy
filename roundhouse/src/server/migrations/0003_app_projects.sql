-- Whether an app may read the board, add ideas to it, and use the memory of projects, over /mcp.
ALTER TABLE apps ADD COLUMN projects INTEGER NOT NULL DEFAULT 0;
