BEGIN;

CREATE TABLE booking.quotation_mail (
  inquiry_id uuid PRIMARY KEY REFERENCES booking.inquiries(id),
  available_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
REVOKE ALL ON booking.quotation_mail FROM PUBLIC;

CREATE FUNCTION booking.queue_quotation_mail() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO booking.quotation_mail(inquiry_id) VALUES (NEW.id);
  RETURN NEW;
END $$;

CREATE TRIGGER quotation_notification AFTER INSERT ON booking.inquiries
FOR EACH ROW WHEN (NEW.kind = 'rfq') EXECUTE FUNCTION booking.queue_quotation_mail();

CREATE FUNCTION booking.claim_quotation_mail(p_target text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH candidate AS (
    SELECT q.inquiry_id FROM booking.quotation_mail q
    JOIN booking.inquiries i ON i.id=q.inquiry_id
    WHERE q.sent_at IS NULL AND q.available_at<=now()
      AND (p_target IS NULL OR i.reference=p_target)
    ORDER BY q.available_at, q.inquiry_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE booking.quotation_mail q SET available_at=now()+interval '5 minutes'
    FROM candidate c WHERE q.inquiry_id=c.inquiry_id RETURNING q.inquiry_id
  )
  SELECT coalesce((SELECT jsonb_build_object('id',i.id,'reference',i.reference,
    'event','quotation','recipient',i.email)
    FROM claimed c JOIN booking.inquiries i ON i.id=c.inquiry_id),'{}'::jsonb)
$$;

CREATE FUNCTION booking.finish_quotation_mail(p_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  UPDATE booking.quotation_mail SET sent_at=now() WHERE inquiry_id=p_id;
  SELECT '{"ok":true}'::jsonb
$$;

REVOKE ALL ON FUNCTION booking.queue_quotation_mail(),booking.claim_quotation_mail(text),
  booking.finish_quotation_mail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.claim_quotation_mail(text),booking.finish_quotation_mail(uuid) TO booking_api;
COMMIT;
