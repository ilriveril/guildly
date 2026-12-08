-- AlterTable
ALTER TABLE "CalendarEvent" ADD COLUMN "rsvpEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "CalendarEventException" ADD COLUMN "rsvpEnabled" BOOLEAN;
