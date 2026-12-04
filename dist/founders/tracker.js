const statusLabels={requested:'Requested',confirmed:'Confirmed',completed:'Completed',declined:'Declined',reviewing:'In review',proposal:'Proposal',accepted:'Accepted'};
const transitions={
  meeting:{requested:[['confirmed','Confirm appointment'],['declined','Decline']],confirmed:[['completed','Mark completed'],['declined','Decline']]},
  rfq:{requested:[['reviewing','Start review'],['declined','Decline']],reviewing:[['proposal','Move to proposal'],['declined','Decline']],proposal:[['accepted','Mark accepted'],['declined','Decline']]}
};
const localDate=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'});
const localTime=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'});
function node(tag,className,text){
  const item=document.createElement(tag);
  if(className)item.className=className;
  if(text!=null)item.textContent=text;
  return item;
}
function fact(label,value){
  const block=node('div','tracker-fact');
  block.append(node('dt','',label),node('dd','',value||'Not provided'));
  return block;
}
export function renderTracker(host,data,kind,offset,actions){
  function control(text,action,className=''){
    const btn=node('button',className,text);
    btn.type='button';
    btn.onclick=async()=>{
      btn.disabled=true;
      try{await action();}catch(error){actions.error(error.message);}finally{btn.disabled=false;}
    };
    return btn;
  }
  const tabs=node('nav','tracker-switch');tabs.setAttribute('aria-label','Request type');
  for(const [key,label,count] of [['meeting','Appointments',data.meetings],['rfq','Quotations',data.quotes]]){
    const tab=control(label,()=>actions.navigate(key,0));
    tab.setAttribute('aria-pressed',String(kind===key));tab.append(node('span','tracker-count',count));tabs.append(tab);
  }
  host.replaceChildren(tabs);
  const meetings=kind==='meeting',total=meetings?data.meetings:data.quotes;
  const header=node('div','queue-heading');
  header.append(node('h2','',meetings?'Appointment requests':'Quotation requests'),node('small','','Newest first'));host.append(header);
  if(!data.items.length)host.append(node('p','tracker-empty',meetings?'No appointment requests yet.':'No quotation requests yet.'));
  for(const row of data.items){
    const card=node('article','request-card');
    const head=node('div','request-head'),identity=node('div','request-identity');
    identity.append(node('small','request-ref',row.reference),node('h3','',row.name));
    if(row.company)identity.append(node('p','company-name',row.company));
    const badge=node('span','request-badge',statusLabels[row.status]||row.status);badge.dataset.status=row.status;
    head.append(identity,badge);card.append(head);
    const facts=node('dl','request-facts');
    facts.append(fact('Email',row.email));
    if(meetings){
      const when=new Date(row.meeting_date+'T'+row.meeting_time+':00+08:00');
      facts.append(fact('Requested appointment',localDate.format(when)+' · '+localTime.format(when)+' PHT'),fact('Meeting method',row.meeting_method));
    }else{
      facts.append(fact('Requested budget',row.budget),fact('Email response',row.email_reply_logged_at?'Reply logged · '+localDate.format(new Date(row.email_reply_logged_at)):'No reply logged'));
    }
    card.append(facts);
    const details=node('details','request-details');details.append(node('summary','','Request details'));
    const more=node('dl','request-facts');more.append(fact('Received',localDate.format(new Date(row.created_at))),fact('Service',row.scope));
    if(meetings && row.meeting_url){
      more.append(fact('Meeting link',row.meeting_url),fact('Confirmation email',row.confirmation_sent_at?'Sent':'Queued'));
    }
    if(row.timeline)more.append(fact('Timeline',row.timeline));
    if(row.brief)more.append(fact('Client notes',row.brief));
    details.append(more);card.append(details);
    const bar=node('div','request-actions');
    for(const [next,label] of transitions[kind][row.status]||[]){
      if(next==='confirmed'){
        const link=node('input','meeting-link');link.type='url';link.required=true;
        link.placeholder='Paste Zoom or Google Meet link';link.setAttribute('aria-label',link.placeholder);
        bar.append(link,control(label,()=>{if(link.reportValidity())return actions.transition(row,next,link.value.trim());},'primary-action'));
      }else bar.append(control(label,()=>actions.transition(row,next),next==='declined'?'quiet-action':'primary-action'));
    }
    if(!meetings){
      const compose=node('a','compose','Compose email');
      compose.href='mailto:'+encodeURIComponent(row.email).replace('%40','@')+'?subject='+encodeURIComponent('StarApple Apps quotation · '+row.reference);
      bar.append(compose);
      if(!row.email_reply_logged_at)bar.append(control('Log email already sent',()=>actions.logReply(row)));
    }
    if(bar.childElementCount)card.append(bar);
    host.append(card);
  }
  if(total>20){
    const pager=node('nav','queue-pager');pager.setAttribute('aria-label','Request pages');
    if(offset)pager.append(control('Previous',()=>actions.navigate(kind,Math.max(0,offset-20))));
    pager.append(node('span','',(offset+1)+'–'+Math.min(offset+20,total)+' of '+total));
    if(offset+20<total)pager.append(control('Next',()=>actions.navigate(kind,offset+20)));
    host.append(pager);
  }
}
