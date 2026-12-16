// Local test stand only. Never import from production.
const names=['Weekend plan','App redesign','November finances','Book list','Morning briefing','Home workshop'];
const prompts=['I have three hours in Lisbon. Where should I go without rushing?','Where do I start with a new interface?','Build an expense table','What should I read on the road?','What is in my plan?','How do I care for a wooden countertop?'];
const answers=['Start with a walk along the Tagus. For three hours I would pick one district — Belem.\n\n1. **Jeronimos Monastery**  \nLook at the facade from the garden side. If there is a queue at the entrance, do not waste time on it.\n2. **Coffee and pastel de nata**  \nStop by a pastry shop on a nearby street.\n3. **Walk to the tower**  \nWalk along the waterfront and leave half an hour for the way back.','First, convenient navigation and a new top bar.','Done. Summary by category:\n\n|Category|Amount|\n|--|--|\n|Transport|320|\n|Coffee|120|','Here are three short story collections.','One meeting today at 12:30.','Wipe the surface with a soft cloth.'];
const chats=names.map((title,n)=>({id:'c'+n,title,instructions:'',use_memory:true,use_history:true}));const jobs=chats.map(({id},n)=>({id:'j'+n,chat_id:id,status:'done',prompt:prompts[n],result:answers[n],created_at:`2026-12-15T${String(14-n).padStart(2,'0')}:26:00`}));const demo=window.demo={jobs,chats,schedules:[],warnings:[],model:'GPT-5',browser_enabled:true,compute_enabled:true,provider_configured:true,requests:[]};let mode={};let serial=10;
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async (url,o={})=>{let path=String(url).split('?')[0];const req=o.body&&typeof o.body==='string'?JSON.parse(o.body):{};
if(path==='/api/state')return reply(demo);
if(path==='/api/chat-tools'){if(o.method==='PUT')mode[req.chat_id]=req.mode;const key=req.chat_id||String(url).split('chat_id=')[1];return reply({compute:true,mode:mode[key]||'off'})}
if(path==='/api/jobs'&&o.method==='POST'){demo.requests.push(req);if(demo.fail)return reply({detail:'Test network error'},503);const id=req.chat_id||'new'+(++serial);if(!req.chat_id)chats.unshift({id,title:req.prompt.slice(0,24)});jobs.unshift({id:'j'+(++serial),chat_id:id,prompt:req.prompt,status:'done',result:'**Demo mode.** The message stayed on this device. No request was sent to a provider.',created_at:new Date().toISOString()});return reply({chat_id:id})}
if(path.startsWith('/api/jobs/')&&o.method==='DELETE'){const job=jobs.find(j=>path.endsWith('/'+j.id));if(job)job.status='cancelled';return reply({})}
if(path.endsWith('ask-cards')||path.endsWith('memory-events'))return reply({cards:[],events:[]});
if(path==='/api/logout')return reply({});
if(path==='/api/providers')return reply({providers:[]});
return reply({detail:'This operation is available only on the server'},503)};
window.EventSource=class{constructor(url){this.url=url;window.live=this}close(){this.closed=true}};
const fakeFetch=window.fetch;
window.fetch=async (u,o={})=>{
 const path=String(u), req=typeof o.body==='string'?JSON.parse(o.body):{};
 if(path==='/api/providers')return reply({items:[{id:'test',name:'Demo · no API',is_default:true,model:'GPT-5'}]});
 if(path==='/api/providers/test/models')return reply({items:['GPT-5','Claude','Gemini'].map(name=>({name,model_id:name,is_chat:true,hidden:false}))});
 if(path==='/api/setup'){const id='new'+(++serial);chats.unshift({id,title:req.title});return reply({chat_id:id})}
 if(path.startsWith('/api/models/')){const c=chats.find(x=>x.id===path.split('/')[3]);if(!c)return reply({},404);if(req.model)c.model=req.model;if(req.thinking_level)c.level=req.thinking_level;return reply({profiles:[],budget:null,selected:'',thinking_level:c.level||'off'})}
 if(path==='/api/model-groups')return reply({groups:[]});
 if(path==='/api/logout'){demo.locked=true;return reply({})}if(path==='/api/state'&&demo.locked)return reply({},401);
 return fakeFetch(u,o)
};
