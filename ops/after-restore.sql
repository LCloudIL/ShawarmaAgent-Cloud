-- Restoring a backup is not a new authorization to submit documents to a provider.
-- Only folder rules and their unfinished jobs are affected. Older backups are valid.
DO $inbox$
BEGIN
  IF to_regclass('public.inbox_rules') IS NOT NULL THEN
    UPDATE public.inbox_rules SET stopped=true WHERE NOT stopped;
    UPDATE public.jobs SET status='cancelled', result=NULL, phase=NULL
      WHERE status IN ('running','queued') AND id IN (SELECT job_id FROM public.inbox_runs);
  END IF;
END
$inbox$;
DO $cloud$
BEGIN
  IF to_regclass('public.missions') IS NOT NULL THEN
    UPDATE public.jobs SET status='cancelled',phase=NULL,result=NULL WHERE status IN ('running','queued') AND id IN (SELECT pending FROM public.missions);
    UPDATE public.missions SET status='failed',pending=NULL,error='Восстановлено из копии. Проверьте расходы до повтора.',revision=revision+1 WHERE status IN ('running','planning','tool_review','tool_running');
    IF to_regclass('public.mission_actions') IS NOT NULL THEN
      UPDATE public.mission_actions SET state='cancelled' WHERE state IN ('review','approved','executing');
    END IF;
  END IF;
  IF to_regclass('public.swarm_turns') IS NOT NULL THEN
    UPDATE public.jobs SET status='cancelled',phase=NULL,result=NULL WHERE status IN ('running','queued') AND id IN (SELECT job_id FROM public.swarm_turns);
    UPDATE public.swarm_turns SET status='cancelled' WHERE status IN ('queued','running');
  END IF;
  IF to_regclass('public.approvals') IS NOT NULL THEN
    UPDATE public.approvals SET state='rejected',decided_at=now() WHERE state='pending';
  END IF;
END
$cloud$;
