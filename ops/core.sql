-- Check the application schema without printing user data. Empty tables are valid.
SELECT id FROM public.chats LIMIT 0;
SELECT seq, id, chat_id, status FROM public.jobs LIMIT 0;
SELECT id, next_at FROM public.schedules LIMIT 0;
