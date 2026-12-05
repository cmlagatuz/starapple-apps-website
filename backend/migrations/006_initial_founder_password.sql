BEGIN;

CREATE TABLE booking.password_issuers (
  auth_user_id uuid PRIMARY KEY REFERENCES booking.admin_members(auth_user_id)
);

ALTER TABLE booking.password_issuers ENABLE ROW LEVEL SECURITY;

CREATE TABLE booking.initial_passwords (
  auth_user_id uuid PRIMARY KEY REFERENCES booking.admin_members(auth_user_id),
  proof text NOT NULL CHECK (proof ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

ALTER TABLE booking.initial_passwords ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION booking.can_issue_password(actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS (SELECT FROM booking.password_issuers WHERE auth_user_id=actor) AND booking.is_admin(actor)
    AND EXISTS (SELECT FROM neon_auth."user" WHERE id=actor AND role='admin')
$$;

CREATE FUNCTION booking.issue_initial_password(actor uuid, target_email text, issued_proof text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid; member booking.admin_members%ROWTYPE;
BEGIN
  IF NOT booking.can_issue_password(actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  SELECT id INTO target FROM neon_auth."user" WHERE lower(email)=lower(trim(target_email))
    AND NOT coalesce(banned,false) AND coalesce(role,'user')='user';
  IF target IS NULL OR target=actor THEN RETURN '{"error":"ineligible_founder"}'; END IF;
  INSERT INTO booking.admin_members(auth_user_id,active,password_ready)
    VALUES(target,true,false) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT member FROM booking.admin_members WHERE auth_user_id=target FOR UPDATE;
  IF NOT member.active OR member.password_ready THEN RETURN '{"error":"ineligible_founder"}'; END IF;
  INSERT INTO booking.initial_passwords AS prior VALUES(target,issued_proof,now(),now()+interval '24 hours')
    ON CONFLICT(auth_user_id) DO UPDATE SET proof=excluded.proof,issued_at=excluded.issued_at,expires_at=excluded.expires_at
    WHERE prior.issued_at < now()-interval '1 minute';
  IF NOT FOUND THEN RETURN '{"error":"recent_issue"}'; END IF;
  RETURN jsonb_build_object('userId',target);
END $$;

CREATE FUNCTION booking.matches_initial_password(target uuid, candidate text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS (SELECT FROM booking.initial_passwords p JOIN booking.admin_members m USING (auth_user_id)
    WHERE p.auth_user_id=target AND p.proof=candidate AND p.expires_at>now() AND m.active AND NOT m.password_ready)
$$;

CREATE FUNCTION booking.complete_issued_password(target uuid, candidate text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM booking.admin_members WHERE auth_user_id=target AND active AND NOT password_ready FOR UPDATE;
  IF NOT FOUND OR NOT booking.matches_initial_password(target,candidate) THEN RETURN '{"error":"invalid_initial"}'; END IF;
  UPDATE booking.admin_members SET password_ready=true WHERE auth_user_id=target;
  DELETE FROM booking.initial_passwords WHERE auth_user_id=target;
  RETURN '{"ok":true}';
END $$;

REVOKE ALL ON FUNCTION booking.can_issue_password(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking.can_issue_password(uuid) TO booking_api;

REVOKE ALL ON FUNCTION booking.issue_initial_password(uuid,text,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking.issue_initial_password(uuid,text,text) TO booking_api;

REVOKE ALL ON FUNCTION booking.matches_initial_password(uuid,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking.matches_initial_password(uuid,text) TO booking_api;

REVOKE ALL ON FUNCTION booking.complete_issued_password(uuid,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking.complete_issued_password(uuid,text) TO booking_api;

REVOKE EXECUTE ON FUNCTION booking.finish_initial_password(uuid) FROM booking_api;

COMMIT;
