BEGIN;
alter table booking.admin_members add column password_ready boolean not null default false;
create or replace function booking.is_admin(p_actor uuid) returns boolean language sql security definer set search_path=pg_catalog as $$ select exists(select 1 from booking.admin_members m join neon_auth."user" u on u.id=m.auth_user_id where m.auth_user_id=p_actor and m.active and m.password_ready and u."emailVerified" and not coalesce(u.banned,false) and exists(select 1 from neon_auth.session s where s."userId"=u.id and s."expiresAt">now())) $$;
create function booking.finish_initial_password(p_actor uuid) returns jsonb language sql security definer set search_path=pg_catalog as $$ with changed as (update booking.admin_members set password_ready=true where auth_user_id=p_actor and active returning 1) select jsonb_build_object('ok',exists(select 1 from changed)) $$;
revoke all on function booking.finish_initial_password(uuid) from public;
grant execute on function booking.finish_initial_password(uuid) to booking_api;
COMMIT;
