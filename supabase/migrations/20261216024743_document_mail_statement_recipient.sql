create or replace function public.save_document_mail_statement_recipient(
  p_delivery_id uuid,
  p_token_hash text,
  p_statement_id uuid,
  p_expected_version timestamptz,
  p_expected_pdf_path text,
  p_recipient jsonb,
  p_new_pdf_path text
)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_delivery public.document_mail_deliveries%rowtype;
  v_statement public.transaction_statements%rowtype;
  v_document jsonb;
  v_document_index integer;
  v_recipient_fields jsonb;
  v_updated_at timestamptz;
begin
  if p_expected_version is null or nullif(p_expected_pdf_path, '') is null
    or jsonb_typeof(p_recipient) is distinct from 'object'
    or p_new_pdf_path is null or p_new_pdf_path = p_expected_pdf_path
    or p_new_pdf_path !~ ('^' || p_delivery_id::text ||
      '/statement-recipient-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]pdf$')
  then
    raise exception using errcode = 'PT400', message = '사업자 정보와 PDF 경로를 확인해 주세요.';
  end if;

  select jsonb_object_agg(field, value) into v_recipient_fields
  from jsonb_each(p_recipient) as input(field, value)
  where field in ('name', 'businessNumber', 'representative', 'address', 'businessCategory', 'businessItem')
    and jsonb_typeof(value) = 'string';
  if v_recipient_fields is null then
    raise exception using errcode = 'PT400', message = '입력한 사업자 정보를 확인해 주세요.';
  end if;

  -- Lock the delivery first, as in complete_document_mail_signature.
  select delivery.* into v_delivery from public.document_mail_deliveries as delivery
  where delivery.id = p_delivery_id and delivery.token_hash = p_token_hash
    and delivery.statement_id = p_statement_id and delivery.state in ('sending', 'sent')
    and delivery.expires_at > clock_timestamp()
  for update;
  if not found then
    raise exception using errcode = 'PT404', message = '거래명세서 링크를 확인해 주세요.';
  end if;

  select document.value, (document.position - 1)::integer into v_document, v_document_index
  from jsonb_array_elements(v_delivery.documents) with ordinality as document(value, position)
  where document.value->>'kind' = 'statement';
  if not found or v_document->>'path' is distinct from p_expected_pdf_path
    or (v_document->>'sourceVersion' is not null
      and (v_document->>'sourceVersion')::timestamptz is distinct from p_expected_version)
  then
    raise exception using errcode = 'PT409', message = '거래명세서가 변경되었습니다. 최신 내용을 확인해 주세요.';
  end if;

  select statement.* into v_statement from public.transaction_statements as statement
  where statement.id = p_statement_id for update;
  if not found or v_delivery.expires_at <= clock_timestamp() then
    raise exception using errcode = 'PT404', message = '거래명세서 링크를 확인해 주세요.';
  end if;
  if v_statement.status <> 'draft' or v_statement.send_attempt_id is not null
    or v_statement.signed_pdf_path is not null or v_statement.updated_at is distinct from p_expected_version
    or (v_document->>'sourceVersion' is null and v_statement.updated_at > v_delivery.created_at)
  then
    raise exception using errcode = 'PT409', message = '거래명세서가 변경되었습니다. 최신 내용을 확인해 주세요.';
  end if;

  v_updated_at := greatest(clock_timestamp(), v_statement.updated_at + interval '1 microsecond');
  update public.transaction_statements
  set business_details = jsonb_set(v_statement.business_details, '{recipient}',
        coalesce(v_statement.business_details->'recipient', '{}'::jsonb) || v_recipient_fields),
      updated_at = v_updated_at
  where id = p_statement_id;

  update public.document_mail_deliveries
  set documents = jsonb_set(v_delivery.documents, array[v_document_index::text],
      v_document || jsonb_build_object('path', p_new_pdf_path, 'sourceVersion', v_updated_at))
  where id = p_delivery_id;

  return v_updated_at;
end;
$$;

revoke all on function public.save_document_mail_statement_recipient(uuid, text, uuid, timestamptz, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_document_mail_statement_recipient(uuid, text, uuid, timestamptz, text, jsonb, text) to service_role;

notify pgrst, 'reload schema';
