BEGIN;
CREATE FUNCTION booking.founder_access(p_actor uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((
    SELECT jsonb_build_object('state', CASE WHEN m.password_ready THEN 'ready' ELSE 'change_password' END)
    FROM booking.admin_members m
    JOIN neon_auth."user" u ON u.id=m.auth_user_id
    WHERE u.id=p_actor AND m.active AND u."emailVerified" AND NOT coalesce(u.banned,false)
      AND EXISTS (SELECT FROM neon_auth.session s WHERE s."userId"=u.id AND s."expiresAt">now())
  ), '{"error":"forbidden"}'::jsonb)
$$;
REVOKE ALL ON FUNCTION booking.founder_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.founder_access(uuid) TO booking_api;
COMMIT;
