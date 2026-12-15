-- CS-12 « Dupliquer » ruling: a scenario draft travels into a solo copy only if every person who wrote in it is the
-- one copying. The document now records who wrote in it (every write path appends its author, once). Documents
-- written before this column have no record: they are never taken for anyone's alone.
ALTER TABLE "ScenarioDocument" ADD COLUMN "contributorIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

-- The job's word for its person when it finished with a caveat (« Le scénario partagé n'est pas copié. »).
ALTER TABLE "ProjectJob" ADD COLUMN "note" TEXT;
