import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('cinematic hero is full-bleed behind content without a video card', async () => {
  const html=await readFile('index.html','utf8');
  const css=await readFile('src/studio-refresh.css','utf8');
  const hero=html.slice(html.indexOf('<section id="hero"'),html.indexOf('</section>',html.indexOf('<section id="hero"')));
  assert.ok(hero.indexOf('class="hero-cinema"') < hero.indexOf('class="wrap hero-layout"'));
  assert.equal((hero.match(/id="hero-film"/g) || []).length, 1);
  assert.equal((hero.match(/class="hero-cinema"/g) || []).length, 1);
  assert.match(css,/\.hero-cinema\{position:absolute;inset:0;width:100%;height:100%/);
  assert.ok(hero.includes('https://www.unkey.com/videos/home/hero-av1.mp4'));
});
test('major sections snap at desktop viewport and small screens retain natural flow',async()=>{
  const html=await readFile('index.html','utf8');
  const css=await readFile('src/studio-refresh.css','utf8');
  assert.equal((html.match(/class="[^"]*page-panel"/g)||[]).length,11);
  assert.match(css,/scroll-snap-type:y mandatory/);
  assert.match(css,/scroll-snap-stop:always/);
  assert.match(css,/@media\(max-height:719px\)/);
  assert.match(css,/@media\(prefers-reduced-motion:reduce\)/);
  assert.doesNotMatch(html,/class="marquee"/);
});
test('both original contact forms remain functional in native, scrollable dialogs',async()=>{
  const html=await readFile('index.html','utf8');
  const main=await readFile('src/main.js','utf8');
  const forms=await readFile('src/forms.js','utf8');
  for(const name of ['meeting','rfq']) {
    assert.ok(html.includes('id="'+name+'-dialog"'));
    assert.ok(html.includes('id="'+name+'-form"'));
    assert.ok(html.includes('data-open-dialog="'+name+'-dialog"'));
  }
  assert.match(main,/dialog\.showModal\(\)/);
  assert.match(forms,/submitMeeting\(fd\)/);
  assert.match(forms,/submitProposal\(fd\)/);
});

test('footer Connect includes the official company LinkedIn page', async()=>{
  const html=await readFile('index.html','utf8');
  const footer=html.slice(html.indexOf('<footer class="footer'));
  assert.match(footer,/href="https:\/\/www\.linkedin\.com\/company\/starappleapps\/"/);
  assert.match(footer,/rel="noopener noreferrer"/);
  assert.ok(footer.indexOf('<strong>Connect</strong>') < footer.indexOf('>LinkedIn ↗</a>'));
});

test('portfolio exposes six project previews and clearly identifies work in development',async()=>{
  const html=await readFile('index.html','utf8');
  const c=html.indexOf('<section id="clients"'),p=html.indexOf('<section class="statement',c);
  const section=html.slice(c,p);
  const cards=section.match(/<article\b[^>]*data-portfolio-card[^>]*>[\s\S]*?<\/article>/g)||[];
  assert.equal(cards.length,6);
  assert.equal(cards.filter(card=>card.includes('data-project-state="development"')).length,3);

  for(const name of ['Armamento Dental Studio','Dawney Animal Clinic','Safwat Recruitment Workspace','AI Virtual Office','C.L.A.I.R.E.','Project D']) {
    const card=cards.find(item=>item.includes(name));
    assert.ok(card,name+' has a visible card');
    assert.match(card,/<h4\b/);
    const button=card.match(/<button\b[^>]*data-portfolio-preview[^>]*>/)?.[0];
    assert.ok(button,name+' has a preview button');
    assert.match(button,/aria-haspopup="dialog"/);
    assert.match(button,/aria-controls="portfolio-dialog"/);
    assert.ok(button.includes('aria-label="Preview '+name+'"'),name+' has an accessible preview name');
    assert.match(card,/<template\b[^>]*data-portfolio-details/);
    if(card.includes('data-project-state="development"')) assert.match(card,/In development/);
  }

  assert.ok(section.includes('https://www.armamentodentalstudio.com/#about'));
  assert.ok(section.includes('https://safwat-recruitment-toolkit.web.app/'));
  assert.match(section,/media\/armamento-dental-wordmark\.svg/);
  assert.match(section,/media\/dawney-animal-clinic\.webp/);
  const dialog=section.match(/<dialog\b[^>]*id="portfolio-dialog"[^>]*>/)?.[0];
  assert.ok(dialog,'project previews use a native dialog');
  assert.match(dialog,/aria-labelledby="portfolio-preview-title"/);
  const close=section.match(/<button\b[^>]*data-portfolio-close[^>]*>/)?.[0];
  assert.ok(close,'project previews have a close button');
  assert.match(close,/aria-label="Close project preview"/);
  assert.doesNotMatch(section,/data-client-carousel|data-client-slide|\binert\b|client-placeholder-one|client-placeholder-two|SAMPLE PORTFOLIO/);
});
