export const manilaToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const monthTitle=new Intl.DateTimeFormat('en',{month:'long',year:'numeric',timeZone:'UTC'});
const dayTitle=new Intl.DateTimeFormat('en',{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'});
const timeLabel=time=>new Intl.DateTimeFormat('en',{hour:'numeric',minute:'2-digit',timeZone:'UTC'}).format(new Date('2000-01-01T'+time+':00Z'));
export function drawCalendar(host,rows,state,actions,node,control,card){
  const start=new Date(state.month+'-01T00:00:00Z');
  const today=manilaToday(), days=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
  const byDay=new Map();
  for(const row of rows){
    if(!byDay.has(row.meeting_date))byDay.set(row.meeting_date,[]);
    byDay.get(row.meeting_date).push(row);
  }
  if(!state.date?.startsWith(state.month)){
    const dates=[...byDay.keys()].sort();
    state.date=dates.find(date=>date>=today) || dates.at(-1) || (today.startsWith(state.month)?today:state.month+'-01');
  }
  function moveMonth(delta){
    const next=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+delta,1));
    return actions.month(next.toISOString().slice(0,7));
  }
  const layout=node('div','calendar-layout'),calendar=node('section','month-calendar'),agenda=node('section','day-agenda');
  const tools=node('div','month-tools'),heading=node('h2','',monthTitle.format(start)),nav=node('div','month-nav');
  for(const [label,action,title] of [['‹',()=>moveMonth(-1),'Previous month'],['Today',()=>{state.date=today;state.id=null;return actions.month(today.slice(0,7));},'Today'],['›',()=>moveMonth(1),'Next month']]){
    const button=control(label,action);button.setAttribute('aria-label',title);nav.append(button);
  }
  tools.append(heading,nav);calendar.append(tools);
  const grid=node('div','month-grid');
  for(const day of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])grid.append(node('small','weekday',day));
  for(let i=0;i<(start.getUTCDay()+6)%7;i++)grid.append(node('span','outside-month'));
  const buttons=[];
  function selectDay(date){
    state.date=date;
    for(const [key,button] of buttons)button.setAttribute('aria-pressed',String(key===date));
    agenda.replaceChildren(node('h2','',dayTitle.format(new Date(date+'T00:00:00Z'))),node('small','timezone','Philippine time · UTC+8'));
    const items=byDay.get(date)||[];
    if(!items.length){agenda.append(node('p','tracker-empty','No appointments for this day.'));return;}
    const chosen=items.find(row=>row.id===state.id)||items[0];
    state.id=chosen.id;
    if(items.length>1){
      const list=node('select','appointment-select');list.setAttribute('aria-label','Appointment on selected day');
      for(const row of items){const option=node('option','',timeLabel(row.meeting_time)+' · '+row.name+' · '+row.status);option.value=row.id;list.append(option);}
      list.value=chosen.id;list.onchange=()=>{state.id=list.value;selectDay(date);agenda.querySelector('select')?.focus();};agenda.append(list);
    }
    agenda.append(card(chosen));
  }
  for(let day=1;day<=days;day++){
    const date=state.month+'-'+String(day).padStart(2,'0'),items=byDay.get(date)||[];
    const button=control(String(day),()=>selectDay(date),'month-day');
    button.setAttribute('aria-label',date+' · '+items.length+' appointments');
    if(date===today)button.setAttribute('aria-current','date');
    if(items.length){
      button.classList.add('has-bookings');
      button.append(node('span','day-count',String(items.length)));
    }
    buttons.push([date,button]);grid.append(button);
  }
  calendar.append(grid);layout.append(calendar,agenda);host.append(layout);selectDay(state.date);
}
