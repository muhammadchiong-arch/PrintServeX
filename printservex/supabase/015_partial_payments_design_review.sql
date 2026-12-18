-- 015: Partial payments (downpayments), payment history, design review, and ID photo sizes.
-- Run once in Supabase → SQL Editor, after 014. Safe to run again.
--
-- Business rules (agreed with the shop owner):
-- - Downpayments are OPTIONAL and can be ANY amount, up to the remaining balance. No minimum.
-- - Every payment is its own row in order_payments. A new payment never changes an old one.
-- - Balance = order total − all payments. It is always calculated, never typed in.
--   Order total = the final price if staff set one, otherwise the estimate.
-- - Order STATUS (Pending → … → Completed) and PAYMENT status (Unpaid, Partially paid, Paid…) stay separate.
-- - Tarpaulin / large-format and design orders with the customer's own file need staff to
--   approve the design before printing starts. A revision request shows on the tracking page.
-- - Refunds are not handled by the system.

-- ===== 1. Payment history =====
create table if not exists public.order_payments (
  id bigint generated always as identity primary key,
  order_id bigint not null references public.orders(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  method text not null check (method in ('cash', 'gcash')),
  reference text check (reference is null or reference ~ '^[A-Z0-9]{8,30}$'),  -- GCash / online reference number
  note text check (note is null or char_length(note) <= 300),
  source text not null default 'counter' check (source in ('counter', 'online', 'before_015')),
  received_at timestamptz not null default now(),
  recorded_by uuid references public.staff_profiles(id),
  recorded_label text not null
);
create index if not exists order_payments_order on public.order_payments (order_id, received_at);
-- One online reference number can't pay for two different things
create unique index if not exists order_payments_reference_unique on public.order_payments (reference) where reference is not null;

alter table public.order_payments enable row level security;
revoke all on public.order_payments from anon, authenticated;
grant select on public.order_payments to authenticated;
drop policy if exists "staff read payments" on public.order_payments;
create policy "staff read payments" on public.order_payments for select to authenticated using (public.is_staff());
-- No insert/update/delete rules: payments are added only by the functions below, never edited or erased.

-- New payment status: some money received, balance not yet zero
alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders add constraint orders_payment_status_check
  check (payment_status in ('unpaid', 'partial', 'pending_verification', 'paid', 'rejected'));

-- Order total and money received so far
create or replace function public.order_total(p_order public.orders) returns numeric
language sql immutable set search_path = '' as $$ select coalesce(p_order.final_amount, p_order.estimated_total) $$;

create or replace function public.order_paid(p_order_id bigint) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(amount), 0) from public.order_payments where order_id = p_order_id
$$;

-- Payment status from the money received (never touches a GCash payment still waiting to be checked)
create or replace function public.refresh_payment_status(p_order_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders;
  v_paid numeric;
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order.payment_status = 'pending_verification' then return; end if;
  v_paid := public.order_paid(p_order_id);
  update public.orders
     set payment_status = case
           when v_paid <= 0 then case when v_order.payment_status = 'rejected' then 'rejected' else 'unpaid' end
           when v_paid >= public.order_total(v_order) then 'paid'
           else 'partial' end
   where id = p_order_id;
end $$;

-- Orders paid before 015: copy each payment into the history once, so nothing is lost
insert into public.order_payments (order_id, amount, method, reference, source, received_at, recorded_by, recorded_label)
select o.id, o.paid_amount, o.payment_method,
       case when o.payment_method = 'gcash' then o.gcash_reference end,
       'before_015', o.paid_at, o.paid_by,
       coalesce((select h.actor_label from public.order_status_history h
                  where h.order_id = o.id and h.status = 'completed' order by h.at desc limit 1), 'Staff')
from public.orders o
where o.paid_at is not null and o.paid_amount > 0 and o.payment_method in ('cash', 'gcash')
  and not exists (select 1 from public.order_payments p where p.order_id = o.id);
-- Online payments confirmed by staff but not yet picked up
insert into public.order_payments (order_id, amount, method, reference, source, received_at, recorded_by, recorded_label)
select o.id, o.payment_amount, 'gcash', o.gcash_reference, 'before_015',
       coalesce(o.payment_verified_at, now()), o.payment_verified_by, coalesce(o.payment_verified_label, 'Staff')
from public.orders o
where o.paid_at is null and o.payment_status = 'paid' and o.payment_amount > 0
  and not exists (select 1 from public.order_payments p where p.order_id = o.id);

-- ===== 2. Staff record a payment (downpayment or any later payment) =====
create or replace function public.staff_record_payment(p_ref text, p_amount numeric, p_method text, p_reference text, p_note text)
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
  -- A balance needs a known total: a line priced by staff needs the final price first
  if v_order.needs_quote and v_order.final_amount is null then
    raise exception 'Set the final price first, so the balance is known';
  end if;
  if p_method not in ('cash', 'gcash') then raise exception 'Choose cash or online payment'; end if;
  if p_method = 'gcash' and v_ref is null then raise exception 'Enter the reference number of the online payment'; end if;
  if v_ref is not null and v_ref !~ '^[A-Z0-9]{8,30}$' then raise exception 'That doesn''t look like a full reference number'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Enter an amount more than ₱0'; end if;

  v_balance := public.order_total(v_order) - public.order_paid(v_order.id);
  if v_balance <= 0 then raise exception 'Order % is already fully paid', p_ref; end if;
  -- Business rule: never more than what is still owed (the change is given at the counter)
  if v_amount > v_balance then
    raise exception 'The balance is only ₱%', to_char(v_balance, 'FM999,999,990.00');
  end if;

  begin
    insert into public.order_payments (order_id, amount, method, reference, note, source, recorded_by, recorded_label)
    values (v_order.id, v_amount, p_method, case when p_method = 'gcash' then v_ref end,
            nullif(left(trim(coalesce(p_note, '')), 300), ''), 'counter', auth.uid(), v_name);
  exception when unique_violation then
    raise exception 'This reference number was already used for another payment';
  end;
  -- Remember how they paid when no method was chosen at checkout (walk-ins before 014)
  update public.orders set payment_method = coalesce(payment_method, p_method) where id = v_order.id;
  perform public.refresh_payment_status(v_order.id);

  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, 'Payment recorded',
          p_ref || ' · ₱' || to_char(v_amount, 'FM999,999,990.00') || ' ' || case p_method when 'cash' then 'cash' else 'online' end ||
          ' · balance ₱' || to_char(v_balance - v_amount, 'FM999,999,990.00'));
end $$;

-- ===== 3. Completing (replaces the 014 version) =====
-- Business rule: completing collects whatever balance is left, as one more payment row.
create or replace function public.staff_complete_order(p_ref text, p_method text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_total numeric(10,2);
  v_balance numeric(10,2);
  v_method text;
  v_note text;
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
    if p_method not in ('cash', 'gcash') then raise exception 'Choose cash or online payment'; end if;
    insert into public.order_payments (order_id, amount, method, source, recorded_by, recorded_label, note)
    values (v_order.id, v_balance, p_method, 'counter', auth.uid(), v_name, 'Balance paid at pickup');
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

-- ===== 4. Online payment check (replaces the 014 version): a confirmed payment goes into the history =====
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
      insert into public.order_payments (order_id, amount, method, reference, source, recorded_by, recorded_label)
      values (v_order.id, v_order.payment_amount, 'gcash', v_order.gcash_reference, 'online', auth.uid(), v_name);
    exception when unique_violation then
      raise exception 'This reference number was already used for another payment';
    end;
    perform public.refresh_payment_status(v_order.id);
  end if;
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, case when p_approve then 'Online payment confirmed' else 'Online payment rejected' end,
          p_ref || ' · ₱' || to_char(v_order.payment_amount, 'FM999,999,990.00') || ' · ref ' || v_order.gcash_reference ||
          case when p_approve then '' else ' · ' || v_reason end);
end $$;

-- ===== 5. Final price (replaces the 014 version) =====
-- Business rule: the final price can't go below what was already paid (refunds aren't handled here).
create or replace function public.staff_set_final_price(p_ref text, p_amount numeric, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_note text := trim(coalesce(p_note, ''));
  v_paid numeric;
begin
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  if v_order.status in ('completed', 'cancelled') then raise exception 'This order is closed'; end if;
  if v_order.payment_status = 'pending_verification' then
    raise exception 'Confirm or reject the online payment first';
  end if;
  if p_amount is null or p_amount < 0 or p_amount > 1000000 then raise exception 'Enter a valid price'; end if;
  v_paid := public.order_paid(v_order.id);
  if round(p_amount, 2) < v_paid then
    raise exception '₱% is already paid, so the final price can''t be lower than that', to_char(v_paid, 'FM999,999,990.00');
  end if;
  if round(p_amount, 2) <> v_order.estimated_total and v_note = '' then
    raise exception 'Add a note that explains the price change';
  end if;

  update public.orders set final_amount = round(p_amount, 2), final_note = nullif(v_note, '') where id = v_order.id;
  perform public.refresh_payment_status(v_order.id);
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, 'Final price edited', p_ref || ' · ₱' ||
          to_char(coalesce(v_order.final_amount, v_order.estimated_total), 'FM999,999,990.00') || ' → ₱' ||
          to_char(round(p_amount, 2), 'FM999,999,990.00'));
end $$;

-- ===== 6. Design review for tarpaulin / large-format and design orders =====
alter table public.orders add column if not exists design_status text not null default 'not_needed';
alter table public.orders drop constraint if exists orders_design_status_check;
alter table public.orders add constraint orders_design_status_check
  check (design_status in ('not_needed', 'pending', 'approved', 'revision'));
alter table public.orders add column if not exists design_note text;            -- what to change (shown to the customer)
alter table public.orders add column if not exists design_reviewed_label text;  -- staff name
alter table public.orders add column if not exists design_reviewed_at timestamptz;

-- A new order line with the customer's own large-format or design file needs a review
create or replace function public.mark_design_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind in ('large_format', 'design') and new.file_name is not null then
    update public.orders set design_status = 'pending' where id = new.order_id and design_status = 'not_needed';
  end if;
  return new;
end $$;
drop trigger if exists order_items_design_review on public.order_items;
create trigger order_items_design_review after insert on public.order_items
  for each row execute function public.mark_design_review();

-- Business rule: printing can't start until the design is approved
create or replace function public.check_design_before_printing() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'pending' and new.status = 'processing' and new.design_status in ('pending', 'revision') then
    raise exception 'Approve the design for % before printing', old.ref;
  end if;
  return new;
end $$;
drop trigger if exists orders_design_before_printing on public.orders;
create trigger orders_design_before_printing before update on public.orders
  for each row execute function public.check_design_before_printing();

create or replace function public.staff_review_design(p_ref text, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.current_staff_name();
  v_order public.orders;
  v_note text := left(trim(coalesce(p_note, '')), 500);
begin
  if p_approve is null then raise exception 'Choose Approve or Request revision'; end if;
  select * into v_order from public.orders where ref = p_ref for update;
  if not found then raise exception 'Order % not found', p_ref; end if;
  if v_order.design_status = 'not_needed' then raise exception 'Order % has no design to review', p_ref; end if;
  if v_order.status <> 'pending' then raise exception 'The design can only be reviewed before printing starts'; end if;
  if not p_approve and length(v_note) < 5 then raise exception 'Tell the customer what to change'; end if;

  update public.orders
     set design_status = case when p_approve then 'approved' else 'revision' end,
         design_note = case when p_approve then null else v_note end,
         design_reviewed_label = v_name,
         design_reviewed_at = now()
   where id = v_order.id;
  insert into public.audit_log (actor_id, actor_label, action, details)
  values (auth.uid(), v_name, case when p_approve then 'Design approved' else 'Design revision requested' end,
          p_ref || case when p_approve then '' else ' · ' || v_note end);
end $$;

-- ===== 7. ID photo sizes: the order form uses these to draw the preview and the print sheet =====
update public.services set defaults = defaults || '{"idPhoto": "1x1"}' where key = 'photo-id-1x1';
update public.services set defaults = defaults || '{"idPhoto": "2x2"}' where key = 'photo-id-2x2';

-- ===== 8. Who may run these =====
revoke execute on function public.order_paid(bigint) from public, anon, authenticated;
revoke execute on function public.refresh_payment_status(bigint) from public, anon, authenticated;
revoke execute on function public.mark_design_review() from public, anon, authenticated;
revoke execute on function public.staff_record_payment(text, numeric, text, text, text) from public, anon;
revoke execute on function public.staff_review_design(text, boolean, text) from public, anon;
grant execute on function public.staff_record_payment(text, numeric, text, text, text) to authenticated;
grant execute on function public.staff_review_design(text, boolean, text) to authenticated;
-- These four keep the permissions they had, set again to be sure
grant execute on function public.staff_complete_order(text, text) to authenticated;
grant execute on function public.staff_verify_payment(text, boolean, text) to authenticated;
grant execute on function public.staff_set_final_price(text, numeric, text) to authenticated;
