-- 개인별 셀렉에도 관리자가 정한 별점(1~5)과 컬러(6~9)를 저장한다.
-- 둘 다 비어 있는 기존 선택은 지금처럼 "선택(★5)"으로 읽는다.
alter table public.person_select_choices
  add column if not exists customer_rating smallint
    check (customer_rating is null or customer_rating between 1 and 5),
  add column if not exists customer_color_label smallint
    check (customer_color_label is null or customer_color_label between 6 and 9);

notify pgrst, 'reload schema';
