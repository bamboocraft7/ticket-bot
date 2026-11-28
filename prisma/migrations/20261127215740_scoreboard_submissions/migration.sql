-- AlterTable
ALTER TABLE "Scoreboard" ADD COLUMN     "moderatorRoleId" TEXT,
ADD COLUMN     "opponentCanConfirm" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ScoreSubmission" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "proofUrl" TEXT,
    "status" "MatchStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedBy" TEXT,
    "channelId" TEXT,
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScoreSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScoreSubmission_boardId_status_idx" ON "ScoreSubmission"("boardId", "status");

-- AddForeignKey
ALTER TABLE "ScoreSubmission" ADD CONSTRAINT "ScoreSubmission_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Scoreboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
