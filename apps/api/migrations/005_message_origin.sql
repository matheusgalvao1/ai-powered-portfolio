-- Marks rows the app wrote on the visitor's behalf: the opening "Hi" and the
-- greeting with its starter question ('welcome'). NULL for everything a
-- person or the model actually produced.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS origin TEXT;
