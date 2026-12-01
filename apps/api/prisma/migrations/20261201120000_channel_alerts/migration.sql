-- Aviso de chip caído: estado do incidente por canal e configuração por workspace.
ALTER TABLE "Channel" ADD COLUMN "alertDownSince" TIMESTAMP(3);
ALTER TABLE "Channel" ADD COLUMN "alertDownSentAt" TIMESTAMP(3);

CREATE TABLE "ChannelAlertSettings" (
    "workspaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "webhookUrl" TEXT,
    "secretEncrypted" TEXT NOT NULL,
    "whatsappPhone" TEXT,
    "whatsappChannelId" TEXT,
    "lastResult" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChannelAlertSettings_pkey" PRIMARY KEY ("workspaceId")
);
ALTER TABLE "ChannelAlertSettings" ADD CONSTRAINT "ChannelAlertSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
