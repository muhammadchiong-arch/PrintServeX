-- 016: GCash-only online payments with a required downpayment. Run once in Supabase → SQL Editor, after 015.
-- Safe to run again.
--
-- Business rules (agreed with the shop owner):
-- - Online customers pay ONLY by GCash. Cash on Pickup is gone from the order form and refused here.
--   Staff can still record cash at the counter (walk-in orders, the balance at pickup).
-- - Online orders need a downpayment, set by the admin in Settings → Payment: a percentage of the
--   order total, or a fixed amount. Default 100% (the whole total, as before) until the admin changes it.
--   The rule is copied onto each order when it is placed, so changing the setting never changes old orders.
-- - Orders with a line "priced by staff" are placed without paying. Staff set the final price, then the
--   customer pays the downpayment by GCash on the tracking page.
-- - A GCash reference or screenshot is never proof by itself: staff confirm it, and only then is it a payment.
-- - An online order can't start processing until the confirmed payments reach the required downpayment.
-- - The customer can send more GCash payments (or send again after a rejection) on the tracking page,
--   one at a time, never more than the balance.
-- - Reuses: orders.payment_* columns (the payment waiting to be checked) and order_payments (confirmed money).

-- ===== 1. Downpayment setting (Settings → Payment) =====
alter table public.shop_settings add column if not exists downpayment_type text not null default 'percent';
alter table public.shop_settings add column if not exists downpayment_value numeric(10,2) not null default 100;
alter table public.shop_settings drop constraint if exists shop_settings_downpayment_check;
alter table public.shop_settings add constraint shop_settings_downpayment_check check (
  (downpayment_type = 'percent' and downpayment_value > 0 and downpayment_value <= 100) or
  (downpayment_type = 'fixed' and downpayment_value > 0 and downpayment_value <= 1000000));

-- The rule in force when the order was placed (null = no required downpayment: walk-ins, orders before 016)
alter table public.orders add column if not exists downpayment_type text check (downpayment_type in ('percent', 'fixed'));
alter table public.orders add column if not exists downpayment_value numeric(10,2) check (downpayment_value > 0);

-- The screenshot of each confirmed GCash payment stays with that payment
alter table public.order_payments add column if not exists receipt_path text;

-- Required downpayment of an order, in pesos. null = none required, or the total isn't known yet.
create or replace function public.required_downpayment(p_order public.orders) returns numeric
language sql immutable set search_path = '' as $$
  select case
    when p_order.downpayment_type is null then null
    when p_order.needs_quote and p_order.final_amount is null then null
    when p_order.downpayment_type = 'percent'
      then round(public.order_total(p_order) * p_order.downpayment_value / 100, 2)
    else least(p_order.downpayment_value, public.order_total(p_order))
  end
$$;

-- ===== 2. Settings → Payment (replaces the 014 version: no Cash on Pickup, adds the downpayment) =====
drop function if exists public.admin_save_payment_settings(boolean, boolean, text, text, text, boolean);
create or replace function public.admin_save_payment_settings(
  p_gcash boolean, p_qr_path text, p_account_name text, p_instructions text, p_receipt_required boolean,
  p_downpayment_type text, p_downpayment_value numeric
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_admin_name();
  v_qr text := nullif(trim(coalesce(p_qr_path, '')), '');
  v_value numeric(10,2) := round(p_downpayment_value, 2);
begin
  if p_gcash is null or p_receipt_required is null then raise exception 'Choose the payment options'; end if;
  if v_qr is not null and v_qr !~ '^gcash-qr-[0-9a-f-]{36}\.(png|jpg)$' then raise exception 'Upload the QR code again'; end if;
  if p_gcash and v_qr is null then raise exception 'Upload the shop''s GCash QR code before turning GCash on'; end if;
  if p_gcash and length(trim(coalesce(p_account_name, ''))) < 2 then raise exception 'Enter the GCash account name customers will see'; end if;
  if p_downpayment_type not in ('percent', 'fixed') then raise exception 'Choose a percentage or a fixed amount for the downpayment'; end if;
  if v_value is null or v_value <= 0 then raise exception 'Enter a downpayment more than 0'; end if;
  if p_downpayment_type = 'percent' and v_value > 100 then raise exception 'The downpayment can''t be more than 100%%'; end if;
  if p_downpayment_type = 'fixed' and v_value > 1000000 then raise exception 'Enter a smaller downpayment'; end if;

  update public.shop_settings set
    cash_enabled = false,   -- Cash on Pickup is no longer offered to online customers
    gcash_enabled = p_gcash,
    gcash_qr_path = v_qr,
    gcash_account_name = nullif(left(trim(coalesce(p_account_name, '')), 80), ''),
    payment_instructions = nullif(left(trim(coalesce(p_instructions, '')), 500), ''),
    receipt_required = p_receipt_required,
    downpayment_type = p_downpayment_type,
    downpayment_value = v_value,
    updated_at = now()
  where id = 1;
  if not found then raise exception 'Shop info row is missing. Run 001_tables.sql.'; end if;

  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, 'Payment settings changed',
          'GCash ' || case when p_gcash then 'on' else 'off' end ||
          ' · downpayment ' || case when p_downpayment_type = 'percent' then to_char(v_value, 'FM990.##') || '%'
                                    else '₱' || to_char(v_value, 'FM999,999,990.00') end ||
          ' · receipt ' || case when p_receipt_required then 'required' else 'optional' end);
end $$;
update public.shop_settings set cash_enabled = false where id = 1;

-- ===== 3. Creating an order (replaces the 014 version; adds the amount paid now) =====
drop function if exists public.create_order(text, text, text, text, numeric, jsonb, uuid, text, uuid, text, text, text);
create or replace function public.create_order(
  p_source text,
  p_customer_name text,
  p_customer_phone text,
  p_customer_email text,
  p_estimated_total numeric,
  p_items jsonb,
  p_created_by uuid,
  p_actor_label text,
  p_checkout_id uuid default null,
  p_payment_method text default null,
  p_gcash_reference text default null,
  p_receipt_path text default null,
  p_payment_amount numeric default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_ref text;
  v_id bigint;
  v_quote boolean := exists (select 1 from jsonb_array_elements(p_items) e where e->>'line_total' is null);
  v_constraint text;
  v_settings public.shop_settings;
  v_dp_type text;
  v_dp_value numeric;
  v_required numeric;
  v_amount numeric(10,2) := round(p_payment_amount, 2);
  v_paying boolean;
begin
  -- Same checkout sent again (double tap, retry after a lost connection): give back the first order
  if p_checkout_id is not null then
    select ref into v_ref from public.orders where checkout_id = p_checkout_id;
    if found then return v_ref; end if;
  end if;

  if p_payment_method is not null and p_payment_method not in ('cash', 'gcash') then raise exception 'Choose how to pay'; end if;
  if p_source = 'online' then
    -- Business rule: online customers pay by GCash only, with the required downpayment
    select * into v_settings from public.shop_settings where id = 1;
    if p_payment_method is distinct from 'gcash' then raise exception 'Online orders are paid by GCash'; end if;
    if not coalesce(v_settings.gcash_enabled, false) or v_settings.gcash_qr_path is null then
      raise exception 'Online payment isn''t available right now. Please contact the shop.';
    end if;
    v_dp_type := v_settings.downpayment_type;
    v_dp_value := v_settings.downpayment_value;
    v_paying := not v_quote;   -- a price confirmed by staff: pay on the tracking page later
    if v_paying then
      v_amount := coalesce(v_amount, p_estimated_total);   -- an older version of the site always paid the whole total
      v_required := case when v_dp_type = 'percent' then round(p_estimated_total * v_dp_value / 100, 2)
                         else least(v_dp_value, p_estimated_total) end;
      if v_amount is null or v_amount < v_required then
        raise exception 'Pay at least the required downpayment of ₱%', to_char(v_required, 'FM999,999,990.00');
      end if;
      if v_amount > p_estimated_total then raise exception 'The amount is more than the order total'; end if;
      if p_gcash_reference is null then raise exception 'Enter the GCash reference number'; end if;
      if v_settings.receipt_required and p_receipt_path is null then raise exception 'Upload a screenshot of your GCash receipt'; end if;
    elsif p_gcash_reference is not null or p_receipt_path is not null or v_amount is not null then
      raise exception 'Pay after staff confirm the final price';
    end if;
  else
    -- Walk-in (staff at the counter): cash, or GCash shown on the customer's phone
    v_paying := p_payment_method = 'gcash';
    if v_paying then
      if v_quote then raise exception 'GCash is only for orders with a final price'; end if;
      if p_gcash_reference is null then raise exception 'Enter the GCash reference number'; end if;
      v_amount := coalesce(v_amount, p_estimated_total);
      if v_amount <= 0 or v_amount > p_estimated_total then raise exception 'Enter an amount up to the order total'; end if;
    elsif p_gcash_reference is not null or p_receipt_path is not null then
      raise exception 'A GCash reference is only for GCash payments';
    end if;
  end if;
  -- A reference already confirmed for another payment can't be used again
  if v_paying and exists (select 1 from public.order_payments where reference = p_gcash_reference) then
    raise exception 'This GCash reference number was already used for another payment';
  end if;

  v_ref := public.next_order_ref();
  begin
    insert into public.orders (ref, source, customer_name, customer_phone, customer_email, estimated_total, created_by, needs_quote,
                               checkout_id, payment_method, payment_status, payment_amount, gcash_reference, receipt_path, payment_submitted_at,
                               downpayment_type, downpayment_value)
    values (v_ref, p_source, p_customer_name, p_customer_phone, nullif(p_customer_email, ''), p_estimated_total, p_created_by, v_quote,
            p_checkout_id, p_payment_method,
            case when v_paying then 'pending_verification' else 'unpaid' end,
            case when v_paying then v_amount end,
            case when v_paying then p_gcash_reference end,
            case when v_paying then p_receipt_path end,
            case when v_paying then now() end,
            v_dp_type, v_dp_value)
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'orders_checkout_id_unique' then
      select ref into v_ref from public.orders where checkout_id = p_checkout_id;
      return v_ref;   -- the same checkout won a race a moment ago
    elsif v_constraint = 'orders_gcash_reference_unique' then
      raise exception 'This GCash reference number was already used for another order';
    end if;
    raise;
  end;

  insert into public.order_items (order_id, position, service_id, service_name, category_name, kind, quantity, details,
                                  file_name, file_size_bytes, storage_path, size_name, paper_name,
                                  color, pages, copies, binding, lamination, rate, binding_price, lamination_price, line_total)
  select v_id, x.position, x.service_id, x.service_name, x.category_name, x.kind, x.quantity, coalesce(x.details, '{}'),
         x.file_name, x.file_size_bytes, x.storage_path, x.size_name, x.paper_name,
         x.color, x.pages, x.copies, coalesce(x.binding, false), coalesce(x.lamination, false), x.rate,
         coalesce(x.binding_price, 0), coalesce(x.lamination_price, 0), x.line_total
  from jsonb_to_recordset(p_items) as x(
    position smallint, service_id uuid, service_name text, category_name text, kind text, quantity int, details jsonb,
    file_name text, file_size_bytes bigint, storage_path text, size_name text, paper_name text,
    color boolean, pages int, copies int, binding boolean, lamination boolean,
    rate numeric, binding_price numeric, lamination_price numeric, line_total numeric);

  insert into public.order_status_history (order_id, status, actor_id, actor_label, note)
  values (v_id, 'pending', p_created_by, p_actor_label, case when p_source = 'walk-in' then 'Walk-in' end);

  return v_ref;
end $$;

-- ===== 4. The customer sends a GCash payment from the tracking page =====
-- Called by the website's server only (service_role), after it checked the reference number and the
-- last 4 digits of the contact number, and that the screenshot is a real picture.
create or replace function public.customer_submit_payment(p_ref text, p_amount numeric, p_reference text, p_receipt_path text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders;
  v_settings public.shop_settings;
  v_amount numeric(10,2) := round(p_amount, 2);
  v_ref text := nullif(upper(regexp_replace(coalesce(p_reference, ''), '[\s-]+', '', 'g')), '');
  v_paid numeric;
  v_balance numeric;
  v_required numeric;
  v_min numeric;
begin
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  select * into v_settings from public.shop_settings where id = 1;
  if not coalesce(v_settings.gcash_enabled, false) or v_settings.gcash_qr_path is null then
    raise exception 'Online payment isn''t available right now. Please contact the shop.';
  end if;
  if v_order.status in ('completed', 'cancelled') then raise exception 'This order is closed'; end if;
  if v_order.payment_status = 'pending_verification' then
    raise exception 'Your last payment is still being checked. Please wait for staff to confirm it.';
  end if;
  if v_order.needs_quote and v_order.final_amount is null then
    raise exception 'Please wait until staff confirm the final price';
  end if;
  if v_ref is null or v_ref !~ '^[A-Z0-9]{8,30}$' then raise exception 'Enter the reference number from your GCash receipt'; end if;
  if v_settings.receipt_required and p_receipt_path is null then raise exception 'Upload a screenshot of your GCash receipt'; end if;

  v_paid := public.order_paid(v_order.id);
  v_balance := public.order_total(v_order) - v_paid;
  if v_balance <= 0 then raise exception 'This order is already fully paid'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Enter the amount you paid'; end if;
  if v_amount > v_balance then raise exception 'The balance is only ₱%', to_char(v_balance, 'FM999,999,990.00'); end if;
  -- The first payment must cover what is still missing of the required downpayment
  v_required := public.required_downpayment(v_order);
  v_min := least(greatest(coalesce(v_required, 0) - v_paid, 0), v_balance);
  if v_amount < v_min then
    raise exception 'Pay at least ₱% to complete the required downpayment', to_char(v_min, 'FM999,999,990.00');
  end if;
  if exists (select 1 from public.order_payments where reference = v_ref)
     or exists (select 1 from public.orders where gcash_reference = v_ref and payment_reject_reason is null and id <> v_order.id) then
    raise exception 'This GCash reference number was already used for another payment';
  end if;

  update public.orders
     set payment_method = 'gcash',
         payment_status = 'pending_verification',
         payment_amount = v_amount,
         gcash_reference = v_ref,
         receipt_path = p_receipt_path,
         payment_submitted_at = now(),
         payment_verified_by = null, payment_verified_at = null, payment_verified_label = null,
         payment_reject_reason = null
   where id = v_order.id;
  insert into public.audit_log (actor_label, action, details)
  values (v_order.customer_name, 'Online payment sent', p_ref || ' · ₱' || to_char(v_amount, 'FM999,999,990.00') || ' · ref ' || v_ref);
end $$;

-- ===== 5. Staff check a GCash payment (replaces the 015 version) =====
-- Confirm: it becomes a payment in the history (with its screenshot). Reject: nothing is added; if some
-- money was already confirmed, the order stays "Partially paid" and the reason is still shown.
create or replace function public.staff_verify_payment(p_ref text, p_approve boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_reason text := left(trim(coalesce(p_reason, '')), 300);
begin
  if p_approve is null then raise exception 'Choose Confirm or Reject'; end if;
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  if v_order.payment_status <> 'pending_verification' then raise exception 'The payment for % was already checked', p_ref; end if;
  if v_order.status = 'cancelled' then raise exception 'This order is cancelled'; end if;
  if not p_approve and v_reason = '' then raise exception 'Enter a reason so the customer knows what to do'; end if;

  update public.orders
     set payment_status = case when p_approve then 'unpaid' else 'rejected' end,   -- set from the history just below
         payment_verified_by = auth.uid(),
         payment_verified_at = now(),
         payment_verified_label = v_name,
         payment_reject_reason = case when p_approve then null else v_reason end
   where id = v_order.id;
  if p_approve then
    begin
      insert into public.order_payments (order_id, amount, method, reference, source, recorded_by, recorded_label, receipt_path)
      values (v_order.id, v_order.payment_amount, 'gcash', v_order.gcash_reference, 'online', auth.uid(), v_name, v_order.receipt_path);
    exception when unique_violation then
      raise exception 'This reference number was already used for another payment';
    end;
  end if;
  perform public.refresh_payment_status(v_order.id);   -- rejected with money already in: back to "Partially paid"
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, case when p_approve then 'Online payment confirmed' else 'Online payment rejected' end,
          p_ref || ' · ₱' || to_char(v_order.payment_amount, 'FM999,999,990.00') || ' · ref ' || v_order.gcash_reference ||
          case when p_approve then '' else ' · ' || v_reason end);
end $$;

-- ===== 6. No printing before the downpayment is confirmed (online orders placed after 016) =====
create or replace function public.check_downpayment_before_printing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_required numeric;
begin
  if old.status = 'pending' and new.status = 'processing' and new.downpayment_type is not null then
    v_required := public.required_downpayment(new);
    if v_required is null then
      raise exception 'Set the final price first. The customer then pays the downpayment by GCash.';
    end if;
    if public.order_paid(new.id) < v_required then
      raise exception 'The required downpayment of ₱% isn''t confirmed yet', to_char(v_required, 'FM999,999,990.00');
    end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_downpayment_before_printing on public.orders;
create trigger orders_downpayment_before_printing before update of status on public.orders
  for each row execute function public.check_downpayment_before_printing();

-- ===== 7. Who may run these =====
revoke execute on function public.create_order(text, text, text, text, numeric, jsonb, uuid, text, uuid, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.create_order(text, text, text, text, numeric, jsonb, uuid, text, uuid, text, text, text, numeric) to service_role;
revoke execute on function public.customer_submit_payment(text, numeric, text, text) from public, anon, authenticated;
grant execute on function public.customer_submit_payment(text, numeric, text, text) to service_role;
revoke execute on function public.admin_save_payment_settings(boolean, text, text, text, boolean, text, numeric) from public, anon;
grant execute on function public.admin_save_payment_settings(boolean, text, text, text, boolean, text, numeric) to authenticated;
revoke execute on function public.check_downpayment_before_printing() from public, anon, authenticated;
grant execute on function public.staff_verify_payment(text, boolean, text) to authenticated;
