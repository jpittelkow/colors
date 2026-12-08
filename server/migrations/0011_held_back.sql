-- One video held back from one child who has its whole channel (ADR 0046): "this channel, but not this video".
-- A row only means something while the child has the channel; taking the channel away removes his rows.
CREATE TABLE held_back (
  profile_id INTEGER NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  PRIMARY KEY (profile_id, item_id)
);
CREATE INDEX held_back_item ON held_back (item_id);
