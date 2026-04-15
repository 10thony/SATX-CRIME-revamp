import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.cron(
  "refresh all datasets daily",
  "0 7 * * *",
  internal.ingest.refreshAllDatasets,
  { days: 90, fetchAll: false },
);

export default crons;
