/* shared: nav state, mobile menu, scroll reveal */
(function(){
  const nav = document.querySelector('.nav');
  const overHero = nav && nav.classList.contains('over-hero');
  function onScroll(){
    if(!nav) return;
    if(overHero){
      if(window.scrollY > 60) nav.classList.add('solid'); else nav.classList.remove('solid');
    }
  }
  window.addEventListener('scroll', onScroll, {passive:true});
  onScroll();

  // mobile menu
  const burger = document.querySelector('.burger');
  const links = document.querySelector('.nav-links');
  if(burger && links){
    burger.addEventListener('click', ()=> links.classList.toggle('open'));
    links.querySelectorAll('a').forEach(a=> a.addEventListener('click', ()=> links.classList.remove('open')));
  }

  // scroll reveal
  const io = new IntersectionObserver((entries)=>{
    entries.forEach(e=>{ if(e.isIntersecting){ e.target.classList.add('in'); io.unobserve(e.target); } });
  }, {threshold:.12});
  document.querySelectorAll('.reveal').forEach(el=> io.observe(el));
})();
