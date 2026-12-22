// Instagram embeds can fail even when the original post is viewable.
// Keep the original link available outside the cross-origin frame.
function instagramPreviewIcon(){
 return '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>';
}
function instagramPreview(post){
 let src='',original='';
 try{
  const u=new URL(post.url);
  const m=u.pathname.match(/^\/(p|reel|tv)\/([\w-]+)\/?$/);
  if(u.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(u.hostname)||u.username||u.password||u.port||!m)throw Error();
  original='https://www.instagram.com/'+m[1]+'/'+m[2]+'/';
  src=original+'embed/';
 }catch{return '<p>Instagram preview unavailable.</p>'}
 return `<div class="instagram-preview">${post.thumbnail?`<a href="${esc(original)}" target="_blank" rel="noopener noreferrer"><img src="${esc(post.thumbnail)}" alt="Instagram post thumbnail" style="display:block;width:100%;max-height:520px;object-fit:contain"></a>`:`<iframe class="post-video" src="${esc(src)}" title="Instagram post preview" loading="lazy" allow="encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`}<p><a href="${esc(original)}" target="_blank" rel="noopener noreferrer">Open on Instagram ↗</a></p></div>`;
}
function loadInstagramPreview(button){
 const src=button.dataset.instagramEmbed;
 if(!/^https:\/\/www\.instagram\.com\/(p|reel|tv)\/[\w-]+\/embed\/$/.test(src))return;
 const frame=document.createElement('iframe');
 frame.src=src;frame.title='Instagram post preview';frame.loading='lazy';frame.referrerPolicy='strict-origin-when-cross-origin';frame.style.cssText='width:100%;height:500px;border:0';
 button.closest('.instagram-preview').append(frame);button.remove();
}
// Link-based feed. Media stays with its original provider.
const marketplaceHome = home;
const marketplaceRegister = register;
const marketplaceDashboard = dashboard;
const marketplaceProfile = profile;
let countries = [];
let creatorSignupStep = 0;
for(const name of ['Hotel','Resort','Club','Music','Sports','Art','Automobile','Real Estate','Health','Pets','Parenting','Finance','Books','Local Business']) if(!allCategories.includes(name)) allCategories.push(name);

function locationSelect(name, label, values, required = true) {
  return `<div><label for="f-${name}">${label}${required?' *':''}</label><select id="f-${name}" name="${name}" ${required?'required':''}><option value="">Select ${label.toLowerCase()}</option>${values.map(v=>`<option value="${esc(v.code)}" ${registration[name]===v.code?'selected':''}>${esc(v.name)}</option>`).join('')}</select></div>`;
}

register = async function(role) {
  if (role !== 'creator') return marketplaceRegister(role);
  registration = {};
  regRole = role;
  creatorSignupStep = 0;
  try { countries = await api('/locations'); await creatorSignup(); }
  catch(error) { toast(error.message); }
};

async function creatorSignup() {
  const states = registration.country ? await api('/locations?country='+encodeURIComponent(registration.country)) : [];
  const fields = creatorSignupStep === 0
    ? field('name','Full name','text',true)+`<div><label for="signup-username">CreoMela username (optional)</label><input id="signup-username" name="username" maxlength="30" autocomplete="username" value="${esc(registration.username||'')}" placeholder="Defaults to Instagram username"></div>`+field('instagramUrl','Instagram profile URL','url',true)+field('whatsapp','WhatsApp number','tel',true)+field('phone','Phone number','tel',true)+field('email','Email ID','email',true)+locationSelect('country','Country',countries)+locationSelect('state','State / region',states,states.length>0)+field('city','City — type your city','text',true)+field('dob','Date of birth','date',true)
    : field('password','Password (at least 10 characters)','password',true)+field('confirmPassword','Confirm password','password',true);
  modal(`<div class="eyebrow">CREATE ID AS CREATOR · ${creatorSignupStep+1} / 2</div><h2>${creatorSignupStep?'Secure your account':'Join CreoMela'}</h2><form id="creator-signup"><div class="signup-fields">${fields}</div>${creatorSignupStep?'<label class="check"><input type="checkbox" name="terms" required> I accept the terms and privacy policy.</label><p class="tiny">Continue saves your account and opens WhatsApp to the CreoMela admin with your application and the details you entered, including date of birth. Your password is never included. Review the message and press Send in WhatsApp. Your account is active immediately.</p>':''}<p class="error" id="form-error" role="alert"></p><div class="form-bottom">${creatorSignupStep?'<button type="button" class="btn secondary" id="signup-back">Back</button>':''}<button class="btn" type="submit">Continue</button></div></form>`,true);
  bindUsernameSuggestions($('#signup-username'));
  if ($('#f-dob')) $('#f-dob').max = new Date().toISOString().slice(0,10);
  if ($('#f-country')) $('#f-country').onchange = async () => {
    Object.assign(registration,Object.fromEntries(new FormData($('#creator-signup'))));
    registration.state='';
    try { await creatorSignup(); } catch(error) { $('#form-error').textContent=error.message; }
  };
  if ($('#signup-back')) $('#signup-back').onclick=()=>{creatorSignupStep=0;creatorSignup()};
  $('#creator-signup').onsubmit=async event=>{
    event.preventDefault();
    Object.assign(registration,Object.fromEntries(new FormData(event.target)));
    if (!creatorSignupStep) {
      const input=$('#signup-username');
      if(input?.value.trim()){
       try{const result=await api('/username-availability?username='+encodeURIComponent(input.value.trim()));if(!result.valid||!result.available){input.dispatchEvent(new Event('input'));$('#form-error').textContent=result.valid?'Username already exists. Please try another username.':'Enter a valid username.';input.focus();return}}catch(error){$('#form-error').textContent=error.message;return}
      }
      creatorSignupStep=1;return creatorSignup()
    }
    if (registration.password !== registration.confirmPassword) { $('#form-error').textContent='Passwords do not match.'; return; }
    const button=event.target.querySelector('[type=submit]');
    button.disabled=true;
    try {
      const result=await api('/register',{method:'POST',body:JSON.stringify({...registration,role:'creator',terms:true})});
      registration={};
      closeModal();
      await refreshSession();
      location.hash='dashboard';
      await dashboard();

    } catch(error) { if(/username already exists/i.test(error.message)){creatorSignupStep=0;await creatorSignup();if($('#form-error'))$('#form-error').textContent=error.message;}else{if($('#form-error')) $('#form-error').textContent=error.message;button.disabled=false;} }
  };
}

function accountEntry() {
  modal('<h2>Your CreoMela profile</h2><p>Create an ID or sign in to your existing account.</p><div class="account-options"><button class="btn" onclick="register(\'creator\')">Create ID as Creator</button><button class="btn secondary" onclick="register(\'brand\')">Create ID as Brand</button><button class="btn secondary" onclick="login()">Log in</button></div>');
}

bottom = function() { return `<nav class="bottom-nav" aria-label="Main navigation"><button onclick="location.hash=''" class="${!location.hash?'active':''}"><span>⌂</span>Home</button><button onclick="location.hash='explore'"><span>⌕</span>Search</button><button onclick="location.hash='categories'"><span>▦</span>Category</button><button onclick="${user?"location.hash='dashboard'":"accountEntry()"}"><span>♙</span>Profile</button></nav>`; };

function postInquiryMailto(post){
 const subject=('More inquiry about this post · @'+post.handle).replace(/[\r\n]/g,' ');
 const body=['Hello CreoMela team,','I would like more information about this post.','',`Creator: ${post.name}`,`Username: @${post.handle}`,`Platform: ${post.type}`,`Post link: ${post.url}`,`Creator profile: ${location.origin}/${encodeURIComponent(post.handle)}`,'','My requirement: '].join('\n');
 return 'mailto:infoo.alok@gmail.com?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body);
}
function shareCreatorPost(postId,handle){
 const url=location.origin+'/'+encodeURIComponent(handle)+'?post='+encodeURIComponent(postId)+'#post-'+encodeURIComponent(postId);
 modal(`<h2>Share post</h2><p>Share this post with your audience.</p><label for="share-post-url">Post link</label><input id="share-post-url" readonly value="${esc(url)}"><div class="profile-buttons"><a class="btn" href="https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}" target="_blank" rel="noopener noreferrer">Share on X</a><button class="btn secondary" id="copy-instagram-link">Copy link for Instagram</button></div><p class="tiny">Paste the copied link into your Instagram story or message.</p>`);
 $('#copy-instagram-link').onclick=async()=>{try{await navigator.clipboard.writeText(url);toast('Link copied.')}catch{const field=$('#share-post-url');field.focus();field.select();toast('Select and copy the link.')}};
}
function creatorTextMarkup(value){
 return String(value||'').split(/(https:\/\/[^\s<>]+)/g).map(part=>/^https:\/\//i.test(part)?`<a href="${esc(part)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>`:esc(part)).join('');
}
function feedPost(post) {
  return `<article class="social-post" id="post-${esc(post.id)}" data-platform="${esc(post.type)}">${post.type==='Text'?`<div class="creator-text-post" style="padding:1.2rem;white-space:pre-wrap;overflow-wrap:anywhere">${creatorTextMarkup(post.url)}</div>`:post.type==='Web link'?`<div style="padding:1.2rem;overflow-wrap:anywhere"><small>Shared link</small><p><a href="${esc(post.url)}" target="_blank" rel="noopener noreferrer">${esc(post.url)}</a></p></div>`:post.type==='Instagram'?instagramPreview(post):post.type==='Direct video'?`<video class="post-video native-video" src="${esc(post.embed)}" playsinline preload="metadata" loop onloadedmetadata="prepareFeedVideo(this)" onpause="this.setAttribute('aria-label','Play video')" tabindex="0" role="button" aria-label="Play video" onclick="toggleFeedVideo(this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggleFeedVideo(this)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"></video><p class="video-error" hidden>This video could not be played. Use a public MP4 or WebM video link.</p>`:`<iframe class="post-video" src="${esc(post.embed)}" title="${esc(post.name)} — ${esc(post.type)} video" loading="lazy" allow="encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>${post.type==='Instagram'?`<p><a href="${esc(post.url)}" target="_blank" rel="noopener noreferrer">Open on Instagram ↗</a> · If unavailable, the post may be private or removed.</p>`:''} `}<div class="post-actions"><button class="post-profile-link" onclick="profile('${esc(post.creator_id)}')" aria-label="View creator profile">${esc(post.handle)}</button>${verificationBadge(post.reviewBadge)}${premiumMark(post.premium)}<div class="post-action-buttons"><button class="text-button" onclick="shareCreatorPost('${esc(post.id)}','${esc(post.handle)}')">Share</button><a class="text-button post-email" href="${esc(postInquiryMailto(post))}" aria-label="Email about this post">Email</a><button class="btn" onclick="collaborate('${esc(post.creator_id)}')">Connect</button></div></div></article>`;
}

home = async function() {
  if(location.hash === '#explore') {
    $('#app').innerHTML=header()+`<main class="social-feed"><h1>Search creators</h1><form class="searchbar" id="search-form"><div class="search-input"><input id="search" aria-label="Search creators" placeholder="Search name, username, city or content" value="${esc(query)}"></div><button class="btn" type="submit">Search</button></form><p id="results" aria-live="polite"></p><div id="feed" class="grid"></div></main>`+footer();
    $('#search-form').onsubmit=event=>{event.preventDefault();query=$('#search').value;loadCreators()};
    return loadCreators();
  }
  $('#app').innerHTML=header()+`<main class="social-feed home-feed"><section class="feed-intro" aria-label="Creator feed"><div><div class="feed-kicker"><span aria-hidden="true"></span> CREOMELA DISCOVER</div><h1>Creator stories</h1><p>Explore the latest work from creators.</p></div><a class="feed-browse" href="#categories" aria-label="Browse categories"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg><span>Categories</span></a></section><div id="social-posts" aria-live="polite" aria-busy="true"><div class="feed-skeleton" role="status"><span class="sr-only">Loading videos</span><div class="skeleton-author"></div><div class="skeleton-video"></div></div></div></main>`+footer();
  try {
    const posts=await api('/posts');
    $('#social-posts').innerHTML=posts.length?posts.map(feedPost).join(''):'<div class="empty"><b>The next story starts here.</b>Approved creators can share Instagram, YouTube, Facebook and Google Drive videos.<br><button class="btn" onclick="accountEntry()">Create your ID</button></div>';
  } catch(error) { $('#social-posts').innerHTML=`<div class="notice">${esc(error.message)} <button onclick="home()">Try again</button></div>`; } finally { $('#social-posts')?.setAttribute('aria-busy','false'); }
};

categoryPage = function() {
  $('#app').innerHTML=header()+`<main class="social-feed"><h1>Find your category</h1><p>Discover creators by the content they make.</p><label for="category-search">Search categories</label><input id="category-search" type="search" placeholder="Cafe, restaurant, hotel, gaming…"><div class="more-categories" id="category-results"></div><button class="category-tile" id="other-category">${categoryThumbnail('Other',0)}<h3>Other</h3><span class="tiny">Describe your category →</span></button></main>`+footer();
  const draw=()=>{
    const term=$('#category-search').value.trim().toLowerCase();
    const matches=allCategories.filter(name=>name!=='Other'&&name.toLowerCase().includes(term));
    $('#category-results').innerHTML=matches.length?matches.map(name=>`<button class="category-tile" data-category="${esc(name)}">${categoryThumbnail(name,allCategories.indexOf(name))}<h3>${esc(name)}</h3><span class="tiny">Send requirement →</span></button>`).join(''):'<p>No matching categories. Try another word.</p>';
    $('#category-results').querySelectorAll('button').forEach(button=>button.onclick=()=>{location.hash='category/'+encodeURIComponent(button.dataset.category)});
  };
  $('#other-category').onclick=()=>{location.hash='category/Other'};
  $('#category-search').oninput=draw;
  draw();
};

let feedVideoObserver;
function prepareFeedVideo(video) {
  if(video.videoWidth && video.videoHeight)video.style.aspectRatio=`${video.videoWidth} / ${video.videoHeight}`;
  if(!('IntersectionObserver' in window))return;
  feedVideoObserver ||= new IntersectionObserver(entries=>entries.forEach(entry=>{
    if(entry.intersectionRatio<0.35)entry.target.pause();
  }),{threshold:[0,0.35]});
  feedVideoObserver.observe(video);
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)document.querySelectorAll('video.native-video').forEach(video=>video.pause());
});
async function toggleFeedVideo(video) {
  if(!video.paused){video.pause();video.setAttribute('aria-label','Play video');return}
  document.querySelectorAll('video.native-video').forEach(other=>{if(other!==video){other.pause();other.setAttribute('aria-label','Play video')}});
  try{await video.play();video.setAttribute('aria-label','Pause video')}catch{toast('This video could not be played. Check that its link is public.')}
}
function openPost(){
 if(!user)return accountEntry();
 if(user.role!=='creator'||user.status!=='approved')return toast('An active creator account is required.');
 modal(`<h2>Create a post</h2><form id="new-post"><label for="post-platform">Platform</label><select id="post-platform" name="platform">${['Direct video','Instagram','YouTube','Facebook','Google Drive','Web link'].map(p=>`<option>${p}</option>`).join('')}</select><label for="post-url">Link</label><input id="post-url" name="url" type="url" required placeholder="https://"><p class="tiny">Share an authorized video or web link.</p><p class="error" id="form-error" role="alert"></p><button class="btn" type="submit">Post</button></form>`);
 $('#new-post').onsubmit=async event=>{
  event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;
  try{await api('/posts',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(event.target)))});closeModal();toast('Posted to your profile and feed.');if(location.hash==='#dashboard')await dashboard();else await home()}
  catch(error){$('#form-error').textContent=error.message;button.disabled=false}
 };
}
function openTweet(){
 if(!user)return accountEntry();
 if(user.role!=='creator'||user.status!=='approved')return toast('An active creator account is required.');
 modal(`<div class="eyebrow">CREATOR TWEET</div><h2>Write a Tweet</h2><form id="new-tweet"><label for="tweet-text">Your message</label><textarea id="tweet-text" required maxlength="280" rows="5" placeholder="What’s happening?"></textarea><p class="tiny" id="tweet-count">0 / 280</p><p class="error" id="tweet-error" role="alert"></p><button class="btn" type="submit">Tweet</button></form>`);
 $('#tweet-text').oninput=()=>$('#tweet-count').textContent=$('#tweet-text').value.length+' / 280';
 $('#new-tweet').onsubmit=async event=>{
  event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;
  try{await api('/posts',{method:'POST',body:JSON.stringify({platform:'Text',text:$('#tweet-text').value})});closeModal();toast('Tweet published.');if(location.hash==='#dashboard')await dashboard();else await home()}
  catch(error){$('#tweet-error').textContent=error.message;button.disabled=false}
 };
}

dashboard = async function() {
  await marketplaceDashboard();
  if(user?.role === 'admin' && dashTab === 'Creator Management') {
    const applications=dashboardData.users.filter(u=>u.role==='creator');
    $('#dashboard-content')?.insertAdjacentHTML('beforeend',applications.map(u=>{
      let details={};try{details=JSON.parse(u.details||'{}')}catch{}
      return `<section class="panel"><h3>${esc(u.name)} — application</h3><p>Application number: ${esc(u.id)}</p><dl>${['handle','instagramUrl','whatsapp','phone','email','countryName','stateName','city','dob'].map(key=>`<dt>${esc(({handle:'Username',instagramUrl:'Instagram',whatsapp:'WhatsApp',phone:'Phone',email:'Email',countryName:'Country',stateName:'State',city:'City',dob:'Date of birth'})[key])}</dt><dd>${esc(details[key]||'—')}</dd>`).join('')}</dl></section>`;
    }).join(''));
  }
  if(user?.role !== 'creator') return;
  const container=$('#dashboard-content');if(!container)return;
  container.insertAdjacentHTML('afterbegin',`<div class="panel"><h3>Your posts</h3><button class="btn" onclick="openPost()">＋ Post</button><div id="my-posts"></div></div>`);
  if(dashTab==='Portfolio') { const old=$('#portfolio-form');if(old)old.remove();const upload=$('#upload-form');if(upload)upload.remove(); }
  try { const posts=await api('/posts?creator='+encodeURIComponent(user.id));$('#my-posts').innerHTML=posts.map(feedPost).join(''); } catch(error) { toast(error.message); }
};

profile = async function(id) {
  await marketplaceProfile(id);
  try { const posts=await api('/posts?creator='+encodeURIComponent(id));if(posts.length) $('#modal .modal').insertAdjacentHTML('beforeend','<h3>Posts</h3>'+posts.map(feedPost).join('')); } catch(error) { toast(error.message); }
};

function verificationBadge(color){
 if(!['blue','yellow','red','green'].includes(color))return '';
 const labels={blue:'Verified profile',yellow:'Verified major creator',red:'Verified CreoMela creator',green:'Verified CreoMela team'};
 const points=Array.from({length:24},(_,i)=>{
  const a=-Math.PI/2+i*Math.PI/12,r=i%2?9.1:11.7;
  return (12+Math.cos(a)*r).toFixed(2)+','+(12+Math.sin(a)*r).toFixed(2);
 }).join(' ');
 return `<span class="verification-badge badge-${color}" role="img" aria-label="${labels[color]}" title="${labels[color]}"><svg viewBox="0 0 24 24" aria-hidden="true"><polygon fill="currentColor" points="${points}"/><path class="badge-check" d="m6.8 12 3.4 3.4 7-7" fill="none" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter"/></svg></span>`;
}
function verifiedLabel(color){return verificationBadge(color)}

function premiumMark(premium){
 if(!premium)return '';
 return `<span class="premium-mark" role="img" aria-label="Premium creator" title="Premium creator"><svg viewBox="0 0 32 28" aria-hidden="true"><path d="m3 8 6 5 7-10 7 10 6-5-3 14H6Z" fill="#f6bf29" stroke="#94620b" stroke-width="1.5" stroke-linejoin="round"/><path d="M6 22h20l-1 3H7Z" fill="#eaa717" stroke="#94620b" stroke-width="1.3"/><g fill="#ffcf40" stroke="#94620b" stroke-width="1.2"><circle cx="3" cy="7" r="2"/><circle cx="16" cy="3" r="2"/><circle cx="29" cy="7" r="2"/></g></svg></span>`;
}
function premiumLabel(premium){return premium?premiumMark(true)+'<span class="premium-label">Premium</span>':''}
