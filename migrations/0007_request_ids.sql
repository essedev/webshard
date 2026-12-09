-- The id the review page gives each comment it sends, so sending again after a lost answer finds the
-- comment already written instead of writing it twice. Null for comments written before, and for
-- those written through the API.

ALTER TABLE comments ADD COLUMN request_id TEXT;

CREATE UNIQUE INDEX comments_request ON comments (mock_id, request_id) WHERE request_id IS NOT NULL;
