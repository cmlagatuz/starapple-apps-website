-- A receipt placed on indefinite hold must not block a later confirmation.
CREATE OR REPLACE FUNCTION booking.claim_mail(p_target text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  WITH candidate AS (
    SELECT q.inquiry_id,q.event FROM booking.meeting_mail q JOIN booking.inquiries i ON i.id=q.inquiry_id
    WHERE (p_target IS NULL OR i.reference=p_target OR i.id::text=p_target) AND q.sent_at IS NULL AND q.available_at<=now() AND i.status IN ('requested','confirmed')
      AND (i.meeting_date+i.meeting_time) AT TIME ZONE 'Asia/Manila'>now()
      AND (q.event='received' OR NOT EXISTS(SELECT FROM booking.meeting_mail earlier WHERE earlier.inquiry_id=q.inquiry_id AND earlier.event='received' AND earlier.sent_at IS NULL AND earlier.available_at <> 'infinity'::timestamptz))
    ORDER BY q.available_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE booking.meeting_mail q SET available_at=now()+interval '5 minutes' FROM candidate c
    WHERE (q.inquiry_id,q.event)=(c.inquiry_id,c.event) RETURNING q.inquiry_id,q.event
  )
  SELECT coalesce((SELECT jsonb_build_object('id',i.id,'event',c.event,'recipient',i.email,'reference',i.reference,
    'day',i.meeting_date,'time',to_char(i.meeting_time,'HH24:MI'),'link',i.meeting_url)
    FROM claimed c JOIN booking.inquiries i ON i.id=c.inquiry_id),'{}'::jsonb)
$function$
;
