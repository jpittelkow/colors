-- What each downloaded video takes on disk: the video and the files beside it (picture, info, subtitles). Recorded
-- when the download finishes, so the library size is a sum, not a walk over every file. NULL: not known yet (a
-- video downloaded before this column); the first size check looks at its files once.
ALTER TABLE items ADD COLUMN file_bytes INTEGER;
