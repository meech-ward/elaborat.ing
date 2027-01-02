-- Written by hand, once: pg_cron has kept a line for every run since the
-- project began. From here on a job keeps a week of them
-- (supabase/schemas/background_work.sql). Emptying the table gives its space
-- back at once, which deleting the lines would not.
truncate table cron.job_run_details;
