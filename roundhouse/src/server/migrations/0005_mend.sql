-- The task that is to make a project's checks pass on its target. While they fail, the other tasks wait for it.
ALTER TABLE projects ADD COLUMN mend INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
