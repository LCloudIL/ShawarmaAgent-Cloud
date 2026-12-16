export async function checkHeader(page){
 const h=page.locator('[data-ui="design2"] [data-d2-header]');
 await h.waitFor({state:'visible'});
 await page.evaluate(()=>document.fonts.ready);
 const result=await h.evaluate(el=>{
  const rect=x=>x.getBoundingClientRect(); const r=rect(el);
  const buttons=[...el.querySelectorAll(':scope > button')];
  const c=buttons[1];const boxes=buttons.map(rect);
  return {count:buttons.length,interactive:el.querySelectorAll('button,a[href],input,[role="button"]:not(button)').length,
   delta:c?.matches('[data-d2-center]')?Math.abs(rect(c).left+rect(c).width/2-r.left-r.width/2):999,
   tooSmall:boxes.some(b=>b.width<44||b.height<44),
   overlap:boxes.some((b,i)=>boxes.slice(i+1).some(v=>Math.max(b.left,v.left)<Math.min(b.right,v.right))),
   old:!!document.querySelector('.tg-header-wrap,header.line.lg-glass'),overflow:el.scrollWidth>el.clientWidth+1};
 });
 if(result.count!==3||result.interactive!==3||result.delta>2||result.tooSmall||result.overlap||result.old||result.overflow)throw Error(JSON.stringify(result));
 return result;
}
