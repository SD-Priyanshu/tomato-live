/* global fetch, setTimeout, console, process */
import {createHmac,randomUUID} from 'node:crypto'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const url='http://127.0.0.1:13000/api'
async function req(path,a,b,h={},port=13000){
 const r=await fetch(url.replace('13000',port)+path,{method:b?'POST':'GET',headers:{'Content-Type':'application/json',...(a?{Authorization:'Bearer '+a.token}:{}),...h},body:b&&JSON.stringify(b)})
 return {...await r.json(),code:r.status}
}
async function main(){
const near={lat:19.002,lng:73.001}
const actors=await req('/eval/actors',null,{near,riders:3,restaurants:1,customers:2,rider_capacity:2},{"X-Include-Menu":"true"})
const {riders:[r,s,t],customers:[c,d],restaurants:[m]}=actors
console.log(actors.code,Object.keys(m),Object.keys(r))
const loc=(a,x=19,port)=>req('/riders/'+a.id+'/location',a,{lat:x,lng:73},{},port)
const offers=async a=>(await req('/riders/'+a.id+'/offers',a)).offers
const accept=(a,o)=>req('/riders/'+a.id+'/offers/'+o.offer_id+'/accept',a,{})
const status=(o,status,a=m)=>req('/orders/'+o.id+'/status',a,{status,reason:'audit cancellation'})
const pay=(o,modify=false)=>{
 const b={id:randomUUID(),type:'payment.succeeded',data:{order_id:o.id,amount:o.total}},time=Math.floor(Date.now()/1000)
 const sig=createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(time+'.'+JSON.stringify(b)).digest('hex')
 if(modify)b.data.amount++
 return req('/payments/webhook',null,b,{'X-Signature':'t='+time+',v1='+sig})
}
async function order(lat=19.005,check=false){
 const b={restaurant_id:m.id,items:[{menu_item_id:m.menu_items[0].id,quantity:1}],delivery_location:{lat,lng:73}}
 const h={'Idempotency-Key':randomUUID()}
 const o=await req('/orders',c,b,h)
 if(check)console.log('order',o,'no key/invalid jwt/other/unpaid/wrong role/modified/unknown/replay', (await req('/orders',c,b)).code,(await req('/orders/'+o.id,{token:'bad'})).code,(await req('/orders/'+o.id,d)).code,(await status(o,'ACCEPTED')).code,(await status(o,'ACCEPTED',c)).code,(await pay(o,true)).code,(await pay({...o,id:randomUUID()})).code,(await req('/orders',c,b,h)).id===o.id)
 console.log('pay/status', (await pay(o)).code, ...(await Promise.all(Array.from({length:check?4:1},()=>status(o,'ACCEPTED')))).map(x=>x.code),(await status(o,'READY')).code)
 return o
}
await loc(r)
const a=await order(19.005,true)
await wait(1300)
const [one]=await offers(r)
console.log('race',one, (await Promise.all(Array.from({length:10},()=>accept(r,one)))).map(x=>x.code))
const far=await order(19.3)
await wait(1000)
console.log('far',await offers(r))
await status(far,'CANCELLED',c)
const b=await order()
await wait(1300)
const [two]=await offers(r)
console.log('batch',await accept(r,two),await req('/riders/me',r))
for(const question of ['Where is my order?','Why is my order late?','When will my order arrive?'])console.log(await req('/support/ask',c,{question,order_id:a.id}))
for(const o of [a,b])console.log((await status(o,'PICKED_UP',r)).code,(await status(o,'DELIVERED',r)).code,await req('/orders/'+o.id,c))
await loc(r);await loc(s,19.01)
const late=await order()
await wait(1200)
const [old]=await offers(r)
console.log('nearest',old)
const codes=await Promise.all(Array.from({length:68},(_,i)=>loc(t,22,i%2?13000:15173).then(x=>x.code)))
console.log('429',codes.filter(x=>x===429).length)
await wait(1600)
console.log('recovery',(await loc(t,22)).code)
await wait(30000)
console.log('late',(await accept(r,old)).code,'retry',await offers(s),'cancel',(await status(late,'CANCELLED',c)).code)
await wait(33000)
await order()
await wait(2000)
console.log('offline',await offers(r),await offers(s),await req('/riders/me',s))
}
main().catch(e=>{console.error(e);process.exitCode=1})


