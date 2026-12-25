-- 맥스튜디오 자가 점검 결과(NAS 재연결 상태, 헤르메스, 디스크 용량)를 담는 칸.
-- 기존 데이터는 바꾸지 않는다. 여러 번 실행해도 안전하다.

alter table public.remote_workers
  add column if not exists self_check jsonb;

comment on column public.remote_workers.self_check is
  'Latest worker self-check snapshot: NAS reconnect state, Hermes gateway, disk capacity.';

notify pgrst, 'reload schema';
