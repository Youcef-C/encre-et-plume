-- Studio 1B « Découper » (round 1): an applied cut, keyed by the client's idempotency key. Additive.
-- CreateTable
CREATE TABLE "ChapterDecoupage" (
    "id" UUID NOT NULL,
    "chapterId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "created" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChapterDecoupage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChapterDecoupage_chapterId_key_key" ON "ChapterDecoupage"("chapterId", "key");

-- CreateIndex
CREATE INDEX "ChapterDecoupage_authorId_idx" ON "ChapterDecoupage"("authorId");

-- AddForeignKey
ALTER TABLE "ChapterDecoupage" ADD CONSTRAINT "ChapterDecoupage_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChapterDecoupage" ADD CONSTRAINT "ChapterDecoupage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
