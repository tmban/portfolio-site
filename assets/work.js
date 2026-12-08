/* Work page: industry filters. Visible cards re-flow into rows of 7·5 / 5·7; one left on its own spans the row. */
(function(){
  var grid=document.querySelector('.wk-section .wk-grid'); if(!grid) return;
  var cards=[].slice.call(grid.querySelectorAll('.wk-card'));
  var btns=[].slice.call(document.querySelectorAll('.wk-filter'));
  function layout(list){
    list.forEach(function(c,i){
      c.classList.remove('wk-span-7','wk-span-5','wk-span-12');
      var pair=Math.floor(i/2), last=(i===list.length-1 && i%2===0);
      c.classList.add(last?'wk-span-12':((i%2===0)===(pair%2===0)?'wk-span-7':'wk-span-5'));
    });
  }
  function apply(ind){
    var shown=[];
    cards.forEach(function(c){
      var on=ind==='all'||c.getAttribute('data-ind')===ind;
      c.classList.toggle('is-hidden',!on); c.classList.remove('is-entering');
      if(on){ void c.offsetWidth; c.classList.add('is-entering'); shown.push(c); }
    });
    layout(shown);
    btns.forEach(function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-ind')===ind)); });
  }
  btns.forEach(function(b){ b.addEventListener('click',function(){ apply(b.getAttribute('data-ind')); }); });
})();
