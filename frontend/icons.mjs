// Reproducible local app icons for source-only checkouts. No network requests.
import { readFileSync,writeFileSync } from 'node:fs';
const icons=JSON.parse(readFileSync('icons.json','utf8'));
for(const name of ['icon-192.png','icon-512.png','maskable.png','wrap.png']){
 const data=Buffer.from(icons[name],'base64');
 if(data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Invalid icon: '+name);
 writeFileSync('public/'+name,data);
}
