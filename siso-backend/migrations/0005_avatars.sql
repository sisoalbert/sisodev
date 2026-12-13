-- Profile photo. The image itself lives in R2 (bucket binding AVATARS); this column stores its
-- object key (`avatars/<random>.<ext>`), which the public assets domain serves. NULL = no photo.
ALTER TABLE users ADD COLUMN avatar_key TEXT;
