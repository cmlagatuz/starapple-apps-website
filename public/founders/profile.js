function make(tag,text){const el=document.createElement(tag);if(text)el.textContent=text;return el;}
async function thumbnail(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('Choose a JPG, PNG or WebP image under 5 MB.');
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=160;
    const size=Math.min(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
    ctx.fillStyle='#281e30';ctx.fillRect(0,0,160,160);
    ctx.drawImage(bitmap,(bitmap.width-size)/2,(bitmap.height-size)/2,size,size,0,0,160,160);
    return canvas.toDataURL('image/jpeg',0.86);
  }finally{bitmap.close();}
}
export function renderIdentity(user,profile,save){
  const box=make('section');box.id='founder-profile';
  const name=profile.codename||user.name||user.email, header=make('div'),mark=make('span',name.trim().slice(0,1).toUpperCase());
  header.className='identity-line';mark.className='avatar-mark';
  let photo=profile.image;
  if(!photo && user.image){
    try{const url=new URL(user.image);if(url.protocol==='https:'&&(url.hostname==='avatars.githubusercontent.com'||url.hostname.endsWith('.googleusercontent.com')))photo=url.href;}catch{}
  }
  if(photo){const img=make('img');img.alt='';img.referrerPolicy='no-referrer';img.src=photo;img.onerror=()=>img.remove();mark.append(img);}
  const label=make('div');label.append(make('strong',name),make('small',profile.position));header.append(mark,label);
  const editor=make('details');editor.className='identity-editor';editor.append(make('summary','Edit profile'));
  const form=make('form');
  function field(text,type,value,max){const label=make('label',text),input=make('input');input.type=type;if(type!=='file')input.value=value;if(max)input.maxLength=max;label.append(input);form.append(label);return input;}
  const codename=field('Name or codename','text',profile.codename,60);codename.placeholder=user.name||'Codename';
  const position=field('Position','text',profile.position,80),file=field('Profile photo','file');file.accept='image/png,image/jpeg,image/webp';
  const remove=make('input');remove.type='checkbox';
  if(profile.image){const reset=make('label','Use account photo instead');reset.prepend(remove);form.append(reset);}
  const submit=make('button','Save profile'),message=make('p');message.setAttribute('role','status');form.append(submit,message);
  form.onsubmit=async event=>{
    event.preventDefault();if(submit.disabled)return;submit.disabled=true;
    try{const data={codename:codename.value,position:position.value};
      if(file.files[0])data.image=await thumbnail(file.files[0]);else if(remove.checked)data.image=null;
      await save(data);
    }catch(e){message.textContent=e.message;}finally{submit.disabled=false;}
  };
  editor.append(form);box.append(header,editor);return box;
}
