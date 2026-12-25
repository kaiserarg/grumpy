-- For reading one person's activity across workspaces, on the business owner's page.
CREATE INDEX activity_user ON activity(user_id, id);
