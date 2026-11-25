-- Hand-written data migration: declarative schemas describe structure, not
-- existing requests. Preserve enabled creator asks and their since cursor
-- while moving them into per-person handoffs. Importing them must not send
-- fresh MCP events. The legacy column remains hidden and frozen.
alter table private.comment_agent_asks disable trigger queue_ask_agent_events;

insert into private.comment_agent_asks(project_id, project_thread_id, asked_by, active, note, revision, created_at)
select t.project_id, t.id, t.created_by, true, null, t.ask_agent_revision,
  coalesce((select max(c.created_at) from public.comments c where c.thread_id = t.id and c.agent_client_id is null), t.created_at)
from public.comment_threads t
where t.ask_agent_revision is not null and t.created_by is not null
on conflict (project_thread_id, asked_by) do nothing;

alter table private.comment_agent_asks enable trigger queue_ask_agent_events;
