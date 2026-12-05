const website = 'https://starappleapps.com';
const mailbox = 'info@starappleapps.com';
const table = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
const font = 'font-family:Arial,Helvetica,sans-serif;';
const mono = "font-family:'Courier New',Courier,monospace;";
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value).replace(/[&<>"']/g, ch => entities[ch]);

function renderEmail({ title, introduction, details = [], action, footer }) {
  const heading = escape(title);
  const rows = details.map(([label, value]) => `<tr><td style="padding:10px 16px;border-bottom:1px solid #ded6e3">
    <p style="margin:0 0 3px;${mono}font-size:12px;line-height:17px;color:#685870">${escape(label)}</p>
    <p style="margin:0;${font}font-size:16px;line-height:23px;color:#211826;font-weight:bold">${escape(value)}</p>
  </td></tr>`).join('');
  const facts = rows ? `<tr><td style="padding:0 26px 22px"><table ${table} width="100%" bgcolor="#f4eff6" style="background-color:#f4eff6;border-radius:10px">${rows}</table></td></tr>` : '';
  const button = action ? `<tr><td style="padding:0 26px 26px"><table ${table}><tr>
    <td bgcolor="#392441" style="background-color:#392441;border-radius:8px;mso-padding-alt:12px 20px">
      <a href="${escape(action.url)}" style="display:inline-block;padding:12px 20px;${font}font-weight:bold;font-size:15px;line-height:20px;color:#ffffff;text-decoration:none">${escape(action.label)}</a>
    </td></tr></table></td></tr>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="X-UA-Compatible" content="IE=edge"><title>${heading}</title></head>
<body style="margin:0;padding:0;background-color:#f1eef2">
<table ${table} width="100%" bgcolor="#f1eef2"><tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="560"><tr><td><![endif]-->
<table ${table} width="100%" bgcolor="#ffffff" style="width:100%;max-width:560px;background-color:#ffffff;border-radius:16px">
<tr><td bgcolor="#121016" style="padding:20px 26px;background-color:#121016;border-radius:16px 16px 0 0;border-bottom:3px solid #c699da">
<table ${table}><tr><td width="48"><img src="${website}/founders/starapple-apps.png" alt="" width="42" height="42" border="0" style="display:block"></td>
<td style="padding-left:5px"><p style="margin:0;${font}font-size:24px;line-height:26px;letter-spacing:-1.2px;font-weight:bold;color:#ffffff">starapple<span style="color:#d6ade5">.</span></p><p style="margin:2px 0 0;${mono}font-size:10px;line-height:13px;letter-spacing:2px;color:#dbcde1">APPS LLC</p></td></tr></table></td></tr>
<tr><td style="padding:30px 26px 20px"><h1 style="margin:0 0 14px;${font}font-size:29px;line-height:35px;letter-spacing:-0.8px;color:#211826">${heading}</h1>
<p style="margin:0;${font}font-size:16px;line-height:25px;color:#493e4d;white-space:pre-line">${escape(introduction)}</p></td></tr>
${facts}${button}
<tr><td bgcolor="#faf8fa" style="padding:18px 26px;background-color:#faf8fa;border-top:1px solid #e3dce6;border-radius:0 0 16px 16px">
${footer ? `<p style="margin:0 0 7px;${font}font-size:14px;line-height:21px;color:#504654">${escape(footer)}</p>` : ''}
<a href="${website}/" style="${font}font-size:13px;line-height:20px;color:#694279">starappleapps.com</a></td></tr>
</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = [title, introduction, ...details.map(([key,value]) => key+' — '+value), action && action.label+' — '+action.url, footer, 'StarApple Apps LLC', website].filter(Boolean).join('\n\n');
  return { html, text };
}

export function renderCorrespondence(title, message) {
  return renderEmail({title, introduction:message});
}

export function renderNotification(job) {
  const reference = ['Request reference', job.reference];
  if (job.event === 'quotation') {
    return renderEmail({
      title:'New quotation request',
      introduction:'Review the project brief and any attachments in your founder workspace.',
      details:[reference],
      action:{label:'Review quotation request',url:website+'/founders'},
      footer:'Reply to this email to contact the requester.'
    });
  }
  const day = new Intl.DateTimeFormat('en-US', { weekday:'long', month:'long', day:'numeric', year:'numeric', timeZone:'UTC' }).format(new Date(job.day+'T00:00:00Z'));
  const [hour, minute] = job.time.split(':');
  const time = (Number(hour)%12 || 12)+':'+minute+(Number(hour)<12?' AM':' PM')+' · Philippine time (UTC+8)';
  const confirmed = job.event === 'confirmed';
  return renderEmail({
    title:confirmed ? 'Your appointment is confirmed' : 'Your meeting request is in',
    introduction:confirmed ? 'We look forward to meeting you. Use the link below when it’s time to join.' : 'We received your appointment request and reserved your preferred time while our founders review it. We’ll email you when it’s confirmed.',
    details:[['Appointment date',day],['Time',time],reference],
    action:confirmed ? {label:'Join meeting',url:job.link} : null,
    footer:'Questions or a change of plans? Reply to reach '+mailbox+'.'
  });
}
