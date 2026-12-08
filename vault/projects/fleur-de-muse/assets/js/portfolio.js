const PROJECTS = [
  // ===== WEDDINGS =====
  { cat:'Weddings', name:"Tiffany", cover:'r0006224',
    desc:"A garden rotunda wrapped in peonies, hydrangea and roses, with petals underfoot.",
    images:['r0006224','img_1490','r0006234','r0006239','r0006216','img_1312'] },
  { cat:'Weddings', name:"Precious", cover:'img_9539',
    desc:"Soft, editorial florals, made once and never repeated.",
    images:['img_9539','img_9210'], videos:['vid_precious'] },
  // ===== EVENTS =====
  { cat:'Events', name:"House of CB", cover:'img_0048',
    desc:"Florals for a fashion house, styled to the collection.",
    images:['img_0048','img_0043','img_0049','img_1356','img_1357','img_6745'] },
  { cat:'Events', name:"L'Oréal", cover:'img_9775',
    desc:"A brand activation dressed end to end, the florals echoing the product.",
    images:['img_9775','img_2571','img_2575'], videos:['vid_loreal'] },
  { cat:'Events', name:"Saltmoor", cover:'img_8395',
    desc:"A private candlelit dinner in deep red. A room you feel before you see.",
    images:['img_8395','img_8387','img_8394'] },
  { cat:'Events', name:"Saltmoor II", cover:'r0003812',
    desc:"A second setting at Saltmoor, in motion.",
    images:['r0003812'], videos:['vid_saltmoor-2','img_6340','img_0295'] },
  { cat:'Events', name:"The Graduation", cover:'img_1244',
    desc:"A towering green and burgundy installation to mark the moment.",
    images:['img_1244'], videos:['vid_steph-graduation'] },
  { cat:'Events', name:"Yvonne's Birthday", cover:'img_0041',
    desc:"A warm, romantic table built around one feeling.",
    images:['img_0041','img_0050'] },
  { cat:'Events', name:"Yvonne's Birthday II", cover:'img_5871',
    desc:"A second look from the celebration.",
    images:['img_5871','img_5875','img_5921','img_5904'], videos:['vid_yvonne'] },
  // ===== STUDIO =====
  { cat:'Studio', name:"Purple Studio", cover:'img_9891',
    desc:"Self-directed studio work. Allium, dahlia and white against the quiet.",
    images:['img_9891','img_9889','img_9892'] },
  { cat:'Studio', name:"In the Studio", cover:'img_8120',
    desc:"Behind the build. The flowers before they become the moment.",
    images:['img_8120'] },
  { cat:'Studio', name:"Studio No.3", cover:'img_7998',
    desc:"A bloom study, close and unhurried.",
    images:['img_7998','img_7994','img_7999'], videos:['vid_studio-3'] },
  { cat:'Studio', name:"Tracey", cover:'img_9109',
    desc:"A study in white and green, clean and still.",
    images:['img_9109','img_9111'], videos:['vid_tracey'] },
];

const collection = document.getElementById('collection');
const ORDER=['Weddings','Events','Studio'];
function renderAll(){
  collection.innerHTML='';
  const g=document.createElement('div'); g.className='grid';
  ORDER.forEach(cat=>{
    PROJECTS.filter(p=>p.cat===cat).forEach((p,idx)=>{
      const el=document.createElement('div'); el.className='item';
      if(idx===0) el.id=cat.toLowerCase();
      const film=p.videos&&p.videos.length?'<span class="film">Film</span>':'';
      el.innerHTML=`<img src="assets/img/${p.cover}_t.jpg" alt="${p.name}">${film}
        <div class="ov"><span class="cat">${p.cat}</span><span class="nm">${p.name}</span></div>`;
      el.addEventListener('click',()=>openModal(p));
      g.appendChild(el);
    });
  });
  collection.appendChild(g);
}
function openModal(p){
  document.getElementById('m-cat').textContent=p.cat;
  document.getElementById('m-name').textContent=p.name;
  document.getElementById('m-desc').textContent=p.desc;
  const g=document.getElementById('m-gallery'); g.innerHTML='';
  (p.images||[]).forEach(img=>{
    const im=document.createElement('img'); im.src='assets/img/'+img+'.jpg'; im.alt=p.name; im.loading='lazy'; g.appendChild(im);
  });
  (p.videos||[]).forEach(v=>{
    const vid=document.createElement('video');
    vid.src='assets/vid/'+v+'.mp4'; vid.poster='assets/img/'+v+'_poster.jpg';
    vid.autoplay=true; vid.muted=true; vid.loop=true; vid.controls=false;
    vid.setAttribute('playsinline',''); vid.setAttribute('muted','');
    g.appendChild(vid);
  });
  document.getElementById('modal').classList.add('open');
  document.body.style.overflow='hidden';
  document.querySelector('.modal-inner').scrollIntoView({block:'start'});
}
function closeModal(){ document.getElementById('modal').classList.remove('open'); document.body.style.overflow=''; }
document.getElementById('mclose').addEventListener('click',closeModal);
document.getElementById('modal').addEventListener('click',e=>{ if(e.target.id==='modal') closeModal(); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeModal(); });

renderAll();
// scroll to a group if linked from the homepage (#weddings/#events/#studio)
if(/^#[a-z0-9-]+$/i.test(location.hash)){
  try{ const el=document.getElementById(location.hash.slice(1)); if(el) setTimeout(()=>el.scrollIntoView({behavior:'smooth',block:'start'}),200); }catch(e){}
}
