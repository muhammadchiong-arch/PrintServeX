-- 017: Walk-in full payment / downpayment, one receipt per payment, admin-only check of online payments.
-- Run once in Supabase → SQL Editor, after 016. Safe to run again.
--
-- Business rules (from the shop's payment requirements):
-- - ONLINE orders (placed from 016 on): GCash only. Full payment or at least the required downpayment.
--   Extra payments are sent by the customer on the tracking page and checked by an ADMIN.
--   Staff can't record cash for them; only an admin can record a GCash payment for them.
--   They can't be completed while a balance is left.
-- - WALK-IN orders: cash or GCash, recorded by staff at the counter. Full payment or at least the required
--   downpayment (the same Settings → Payment rule) when the order is made; more payments any time later.
--   A walk-in GCash payment is recorded by staff who saw it on the customer's phone, with its reference number.
-- - Every payment is one row in order_payments, never edited or deleted. Each row keeps the balance left
--   right after it, so every receipt shows the previous and the remaining balance as they were then.
-- - Only confirmed money is in order_payments: a GCash payment waiting for an admin never reduces the balance.
-- - Orders from before 016 (Cash on Pickup) keep working as before.

-- ===== 1. Balance after each payment (for receipts) =====
alter table public.order_payments add column if not exists balance_after numeric(10,2);

create or replace function public.set_payment_balance_after() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders;
begin
  select * into v_order from public.orders where id = new.order_id;
  new.balance_after := greatest(public.order_total(v_order) - public.order_paid(new.order_id) - new.amount, 0);
  return new;
end $$;
drop trigger if exists order_payments_balance_after on public.order_payments;
create trigger order_payments_balance_after before insert on public.order_payments
  for each row execute function public.set_payment_balance_after();

-- Payments made before 017: work it out from the order total and the payments before each one
update public.order_payments p
   set balance_after = greatest(x.total - x.running, 0)
  from (select pp.id, public.order_total(o) as total,
               sum(pp.amount) over (partition by pp.order_id order by pp.received_at, pp.id) as running
          from public.order_payments pp join public.orders o on o.id = pp.order_id) x
 where x.id = p.id and p.balance_after is null;

-- Online orders under the GCash-only rules (placed from 016 on)
create or replace function public.is_gcash_only(p_order public.orders) returns boolean
language sql immutable set search_path = '' as $$ select p_order.source = 'online' and p_order.downpayment_type is not null $$;

-- ===== 2. Creating an order (replaces the 016 version): walk-ins pay full or a downpayment at the counter =====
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
  v_required numeric;
  v_amount numeric(10,2) := round(p_payment_amount, 2);
  v_paying boolean;
  v_walkin_paid boolean := false;
begin
  -- Same checkout sent again (double tap, retry after a lost connection): give back the first order
  if p_checkout_id is not null then
    select ref into v_ref from public.orders where checkout_id = p_checkout_id;
    if found then return v_ref; end if;
  end if;

  select * into v_settings from public.shop_settings where id = 1;
  if p_payment_method is not null and p_payment_method not in ('cash', 'gcash') then raise exception 'Choose how to pay'; end if;
  v_paying := not v_quote;   -- a price confirmed by staff: the payment comes after the final price
  if v_paying then
    v_required := case when v_settings.downpayment_type = 'percent' then round(p_estimated_total * v_settings.downpayment_value / 100, 2)
                       else least(v_settings.downpayment_value, p_estimated_total) end;
  end if;

  if p_source = 'online' then
    -- Business rule: online customers pay by GCash only, at least the required downpayment
    if p_payment_method is distinct from 'gcash' then raise exception 'Online orders are paid by GCash'; end if;
    if not coalesce(v_settings.gcash_enabled, false) or v_settings.gcash_qr_path is null then
      raise exception 'Online payment isn''t available right now. Please contact the shop.';
    end if;
    if v_paying then
      v_amount := coalesce(v_amount, p_estimated_total);
      if v_amount < v_required then raise exception 'Pay at least the required downpayment of ₱%', to_char(v_required, 'FM999,999,990.00'); end if;
      if v_amount > p_estimated_total then raise exception 'The amount is more than the order total'; end if;
      if p_gcash_reference is null then raise exception 'Enter the GCash reference number'; end if;
      if v_settings.receipt_required and p_receipt_path is null then raise exception 'Upload a screenshot of your GCash receipt'; end if;
    elsif p_gcash_reference is not null or p_receipt_path is not null or v_amount is not null then
      raise exception 'Pay after staff confirm the final price';
    end if;
  else
    -- Walk-in: staff record the money received at the counter (cash, or GCash seen on the customer's phone)
    if v_paying then
      if p_payment_method is null then raise exception 'Choose cash or GCash'; end if;
      if v_amount is null or v_amount <= 0 then raise exception 'Enter the amount received'; end if;
      if v_amount < v_required then raise exception 'The required downpayment is ₱%', to_char(v_required, 'FM999,999,990.00'); end if;
      if v_amount > p_estimated_total then raise exception 'The amount is more than the order total'; end if;
      if p_payment_method = 'gcash' and p_gcash_reference is null then raise exception 'Enter the GCash reference number'; end if;
      if p_payment_method = 'cash' and (p_gcash_reference is not null or p_receipt_path is not null) then
        raise exception 'A GCash reference is only for GCash payments';
      end if;
      v_walkin_paid := true;
    elsif p_gcash_reference is not null or p_receipt_path is not null or v_amount is not null then
      raise exception 'Set the final price first, then record the payment';
    end if;
  end if;
  -- A reference number can pay for one thing only
  if p_gcash_reference is not null and (
       exists (select 1 from public.order_payments where reference = p_gcash_reference)
       or exists (select 1 from public.orders where gcash_reference = p_gcash_reference and payment_reject_reason is null)) then
    raise exception 'This GCash reference number was already used for another payment';
  end if;

  v_ref := public.next_order_ref();
  begin
    insert into public.orders (ref, source, customer_name, customer_phone, customer_email, estimated_total, created_by, needs_quote,
                               checkout_id, payment_method, payment_status, payment_amount, gcash_reference, receipt_path, payment_submitted_at,
                               downpayment_type, downpayment_value)
    values (v_ref, p_source, p_customer_name, p_customer_phone, nullif(p_customer_email, ''), p_estimated_total, p_created_by, v_quote,
            p_checkout_id, p_payment_method,
            case when p_source = 'online' and v_paying then 'pending_verification' else 'unpaid' end,
            case when p_source = 'online' and v_paying then v_amount end,
            case when p_source = 'online' and v_paying then p_gcash_reference end,
            case when p_source = 'online' and v_paying then p_receipt_path end,
            case when p_source = 'online' and v_paying then now() end,
            v_settings.downpayment_type, v_settings.downpayment_value)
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

  -- The walk-in payment received now: the first row of the payment history
  if v_walkin_paid then
    insert into public.order_payments (order_id, amount, method, reference, note, source, recorded_by, recorded_label, receipt_path)
    values (v_id, v_amount, p_payment_method, case when p_payment_method = 'gcash' then p_gcash_reference end,
            case when v_amount < p_estimated_total then 'Downpayment' else 'Full payment' end,
            'counter', p_created_by, p_actor_label, case when p_payment_method = 'gcash' then p_receipt_path end);
    perform public.refresh_payment_status(v_id);
    insert into public.audit_log (actor_id, actor_label, action, details)
    values (p_created_by, p_actor_label, 'Payment recorded',
            v_ref || ' · ₱' || to_char(v_amount, 'FM999,999,990.00') || ' ' || p_payment_method ||
            ' · balance ₱' || to_char(p_estimated_total - v_amount, 'FM999,999,990.00'));
  end if;

  return v_ref;
end $$;

-- ===== 3. Staff record a payment (replaces the 015 version; adds the GCash screenshot) =====
drop function if exists public.staff_record_payment(text, numeric, text, text, text);
create or replace function public.staff_record_payment(p_ref text, p_amount numeric, p_method text, p_reference text, p_note text,
                                                       p_receipt_path text default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_amount numeric(10,2) := round(p_amount, 2);
  v_ref text := nullif(upper(regexp_replace(coalesce(p_reference, ''), '[\s-]+', '', 'g')), '');
  v_balance numeric;
begin
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  if v_order.status in ('completed', 'cancelled') then raise exception 'This order is closed'; end if;
  if v_order.payment_status = 'pending_verification' then
    raise exception 'Confirm or reject the online payment for % first', p_ref;
  end if;
  if v_order.needs_quote and v_order.final_amount is null then
    raise exception 'Set the final price first, so the balance is known';
  end if;
  if p_method not in ('cash', 'gcash') then raise exception 'Choose cash or GCash'; end if;
  -- Business rule: online orders are paid by GCash, and only an admin may count an online payment
  if public.is_gcash_only(v_order) then
    if p_method = 'cash' then raise exception 'Online orders are paid by GCash only'; end if;
    if not public.is_admin() then raise exception 'Only an admin can record a GCash payment for an online order'; end if;
  end if;
  if p_method = 'gcash' and v_ref is null then raise exception 'Enter the GCash reference number'; end if;
  if v_ref is not null and v_ref !~ '^[A-Z0-9]{8,30}$' then raise exception 'That doesn''t look like a full reference number'; end if;
  if p_method = 'cash' and (v_ref is not null or p_receipt_path is not null) then raise exception 'A GCash reference is only for GCash payments'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Enter an amount more than ₱0'; end if;
  if v_ref is not null and exists (select 1 from public.orders where gcash_reference = v_ref and payment_reject_reason is null) then
    raise exception 'This reference number was already used for another payment';
  end if;

  v_balance := public.order_total(v_order) - public.order_paid(v_order.id);
  if v_balance <= 0 then raise exception 'Order % is already fully paid', p_ref; end if;
  if v_amount > v_balance then raise exception 'The balance is only ₱%', to_char(v_balance, 'FM999,999,990.00'); end if;

  begin
    insert into public.order_payments (order_id, amount, method, reference, note, source, recorded_by, recorded_label, receipt_path)
    values (v_order.id, v_amount, p_method, v_ref, nullif(left(trim(coalesce(p_note, '')), 300), ''), 'counter', auth.uid(), v_name,
            case when p_method = 'gcash' then p_receipt_path end);
  exception when unique_violation then
    raise exception 'This reference number was already used for another payment';
  end;
  update public.orders set payment_method = coalesce(payment_method, p_method) where id = v_order.id;
  perform public.refresh_payment_status(v_order.id);

  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, 'Payment recorded',
          p_ref || ' · ₱' || to_char(v_amount, 'FM999,999,990.00') || ' ' || p_method ||
          ' · balance ₱' || to_char(v_balance - v_amount, 'FM999,999,990.00'));
end $$;

-- ===== 4. Completing (replaces the 015 version): a GCash balance needs its reference number =====
drop function if exists public.staff_complete_order(text, text);
create or replace function public.staff_complete_order(p_ref text, p_method text, p_reference text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_total numeric(10,2);
  v_balance numeric(10,2);
  v_method text;
  v_note text;
  v_ref text := nullif(upper(regexp_replace(coalesce(p_reference, ''), '[\s-]+', '', 'g')), '');
begin
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  if v_order.status = 'completed' then raise exception 'Payment for % is already recorded', p_ref; end if;
  if v_order.status <> 'ready' then raise exception 'Order % must be Ready for Pickup before payment', p_ref; end if;
  if v_order.payment_status = 'pending_verification' then
    raise exception 'Confirm or reject the online payment for % first', p_ref;
  end if;

  v_total := public.order_total(v_order);
  v_balance := v_total - public.order_paid(v_order.id);
  if v_balance > 0 then
    if public.is_gcash_only(v_order) then
      raise exception 'The balance of ₱% isn''t paid yet. The customer pays it by GCash on the tracking page.', to_char(v_balance, 'FM999,999,990.00');
    end if;
    if p_method not in ('cash', 'gcash') then raise exception 'Choose cash or GCash'; end if;
    if p_method = 'gcash' and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,30}$') then raise exception 'Enter the GCash reference number'; end if;
    begin
      insert into public.order_payments (order_id, amount, method, reference, source, recorded_by, recorded_label, note)
      values (v_order.id, v_balance, p_method, case when p_method = 'gcash' then v_ref end, 'counter', auth.uid(), v_name, 'Balance paid at pickup');
    exception when unique_violation then
      raise exception 'This reference number was already used for another payment';
    end;
    v_method := p_method;
    v_note := 'Paid ₱' || to_char(v_balance, 'FM999,999,990.00') || ' ' || p_method ||
              case when v_balance < v_total then ' (balance)' else '' end;
  else
    v_method := coalesce((select p.method from public.order_payments p where p.order_id = v_order.id order by p.received_at desc limit 1),
                         v_order.payment_method, 'cash');
    v_note := 'Fully paid before pickup';
  end if;

  update public.orders
     set status = 'completed', payment_method = v_method, payment_status = 'paid',
         paid_amount = v_total, paid_at = now(), paid_by = auth.uid()
   where id = v_order.id;
  insert into public.order_status_history (order_id, status, actor_id, actor_label, note)
  values (v_order.id, 'completed', auth.uid(), v_name, v_note);
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, 'Order completed', p_ref || ' · ' || v_note);
end $$;

-- ===== 5. Checking an online GCash payment (replaces the 016 version): admins only =====
create or replace function public.staff_verify_payment(p_ref text, p_approve boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_order public.orders;
  v_reason text := left(trim(coalesce(p_reason, '')), 300);
begin
  if not public.is_admin() then raise exception 'Only an admin can confirm or reject online payments'; end if;
  v_name := public.current_admin_name();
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
  perform public.refresh_payment_status(v_order.id);
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, case when p_approve then 'Online payment confirmed' else 'Online payment rejected' end,
          p_ref || ' · ₱' || to_char(v_order.payment_amount, 'FM999,999,990.00') || ' · ref ' || v_order.gcash_reference ||
          case when p_approve then '' else ' · ' || v_reason end);
end $$;

-- ===== 6. Who may run these =====
revoke execute on function public.set_payment_balance_after() from public, anon, authenticated;
revoke execute on function public.create_order(text, text, text, text, numeric, jsonb, uuid, text, uuid, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.create_order(text, text, text, text, numeric, jsonb, uuid, text, uuid, text, text, text, numeric) to service_role;
revoke execute on function public.staff_record_payment(text, numeric, text, text, text, text) from public, anon;
grant execute on function public.staff_record_payment(text, numeric, text, text, text, text) to authenticated;
revoke execute on function public.staff_complete_order(text, text, text) from public, anon;
grant execute on function public.staff_complete_order(text, text, text) to authenticated;
grant execute on function public.staff_verify_payment(text, boolean, text) to authenticated;
