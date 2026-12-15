-- DR-4: « Sens de lecture » remembered per reader and per work (null = the format default). Additive.
CREATE TYPE "ReadingDirection" AS ENUM ('ltr', 'rtl');
ALTER TABLE "WorkPreference" ADD COLUMN "readingDirection" "ReadingDirection";
