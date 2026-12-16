// Только локальный тестовый стенд. Никогда не импортировать из production.
const names=['План на выходные','Редизайн приложения','Финансы за ноябрь','Список книг','Утренний брифинг','Домашняя мастерская'];
const prompts=['У меня три часа в Лиссабоне. Куда пойти без спешки?','С чего начать новый интерфейс?','Собери таблицу расходов','Что почитать в дороге?','Что у меня в плане?','Как ухаживать за деревянной столешницей?'];
const answers=['Начни с прогулки вдоль Тежу. На три часа я бы выбрал один район — Белен.\n\n1. **Монастырь Жеронимуш**  \nПосмотри на фасад со стороны сада. Если у входа очередь, не трать на неё время.\n2. **Кофе и паштел-де-ната**  \nЗайди в кондитерскую на соседней улице.\n3. **Прогулка к башне**  \nПройди вдоль набережной и оставь полчаса на обратную дорогу.','Сначала — удобная навигация и новый верхний бар.','Готово. Сводка по категориям:\n\n|Категория|Сумма|\n|--|--|\n|Транспорт|320|\n|Кофе|120|','Вот три коротких сборника рассказов.','Сегодня одна встреча в 12:30.','Протирай поверхность мягкой салфеткой.'];
const chats=names.map((title,n)=>({id:'c'+n,title,instructions:'',use_memory:true,use_history:true}));const jobs=chats.map(({id},n)=>({id:'j'+n,chat_id:id,status:'done',prompt:prompts[n],result:answers[n],created_at:`2026-12-15T${String(14-n).padStart(2,'0')}:26:00`}));const demo=window.demo={jobs,chats,schedules:[],warnings:[],model:'GPT-5',browser_enabled:true,compute_enabled:true,provider_configured:true,requests:[]};let mode={};let serial=10;
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async (url,o={})=>{let path=String(url).split('?')[0];const req=o.body&&typeof o.body==='string'?JSON.parse(o.body):{};
if(path==='/api/state')return reply(demo);
if(path==='/api/chat-tools'){if(o.method==='PUT')mode[req.chat_id]=req.mode;const key=req.chat_id||String(url).split('chat_id=')[1];return reply({compute:true,mode:mode[key]||'off'})}
if(path==='/api/jobs'&&o.method==='POST'){demo.requests.push(req);if(demo.fail)return reply({detail:'Ошибка тестовой сети'},503);const id=req.chat_id||'new'+(++serial);if(!req.chat_id)chats.unshift({id,title:req.prompt.slice(0,24)});jobs.unshift({id:'j'+(++serial),chat_id:id,prompt:req.prompt,status:'done',result:'**Демо-режим.** Сообщение осталось на этом устройстве. Запрос не отправлялся провайдеру.',created_at:new Date().toISOString()});return reply({chat_id:id})}
if(path.startsWith('/api/jobs/')&&o.method==='DELETE'){const job=jobs.find(j=>path.endsWith('/'+j.id));if(job)job.status='cancelled';return reply({})}
if(path.endsWith('ask-cards')||path.endsWith('memory-events'))return reply({cards:[],events:[]});
if(path==='/api/logout')return reply({});
if(path==='/api/providers')return reply({providers:[]});
return reply({detail:'Эта операция доступна только на сервере'},503)};
window.EventSource=class{constructor(url){this.url=url;window.live=this}close(){this.closed=true}};
const fakeFetch=window.fetch;
window.fetch=async (u,o={})=>{
 const path=String(u), req=typeof o.body==='string'?JSON.parse(o.body):{};
 if(path==='/api/providers')return reply({items:[{id:'test',name:'Демо · без API',is_default:true,model:'GPT-5'}]});
 if(path==='/api/providers/test/models')return reply({items:['GPT-5','Claude','Gemini'].map(name=>({name,model_id:name,is_chat:true,hidden:false}))});
 if(path==='/api/setup'){const id='new'+(++serial);chats.unshift({id,title:req.title});return reply({chat_id:id})}
 if(path.startsWith('/api/models/')){const c=chats.find(x=>x.id===path.split('/')[3]);if(!c)return reply({},404);if(req.model)c.model=req.model;if(req.thinking_level)c.level=req.thinking_level;return reply({profiles:[],budget:null,selected:'',thinking_level:c.level||'off'})}
 if(path==='/api/model-groups')return reply({groups:[]});
 if(path==='/api/logout'){demo.locked=true;return reply({})}if(path==='/api/state'&&demo.locked)return reply({},401);
 return fakeFetch(u,o)
};
