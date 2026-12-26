// Loop Score engine. Runs entirely in the browser. scoreRoute([[lat, lon], ...]) -> result
const LoopScore=(()=>{
const C=typeof ClipperLib!=='undefined'?ClipperLib:require('./clipper.js');
const W={tol:.6,circ:5,round:.8,skinny:1,cut:.5,wiggle:.7,size:1.2,approach:.65,wander:2.5,clean:.15,cont:.12,track:.5,gen:1.4};
const R=15,MILE=1609.344,NORM=1.25,U=100;            // R: half-width in meters of the ribbon around the route; U: units per meter
const clamp=x=>Math.min(1,Math.max(0,x)),hyp=Math.hypot;
const toC=p=>p.map(([x,y])=>({X:Math.round(x*U),Y:Math.round(y*U)})),fromC=p=>p.map(q=>[q.X/U,q.Y/U]);
const {ptSubject,ptClip}=C.PolyType,{ctUnion,ctIntersection,ctDifference}=C.ClipType,NZ=C.PolyFillType.pftNonZero;
const area=p=>{let a=0;for(let i=0,j=p.length-1;i<p.length;j=i++)a+=p[j][0]*p[i][1]-p[i][0]*p[j][1];return a/2};
const perim=p=>{let s=0;for(let i=0,j=p.length-1;i<p.length;j=i++)s+=hyp(p[i][0]-p[j][0],p[i][1]-p[j][1]);return s};
const len=p=>{let s=0;for(let i=1;i<p.length;i++)s+=hyp(p[i][0]-p[i-1][0],p[i][1]-p[i-1][1]);return s};
const total=ps=>Math.abs(ps.reduce((s,p)=>s+C.Clipper.Area(p),0))/U/U;
function simplify(P,tol){                              // Douglas-Peucker
  const keep=new Uint8Array(P.length);keep[0]=keep[P.length-1]=1;const st=[[0,P.length-1]];
  while(st.length){const[a,b]=st.pop();let m=tol,k=-1;const[x0,y0]=P[a],dx=P[b][0]-x0,dy=P[b][1]-y0,L=dx*dx+dy*dy;
    for(let i=a+1;i<b;i++){const t=L?clamp(((P[i][0]-x0)*dx+(P[i][1]-y0)*dy)/L):0,d=hyp(P[i][0]-x0-t*dx,P[i][1]-y0-t*dy);if(d>m){m=d;k=i}}
    if(k>0){keep[k]=1;st.push([a,k],[k,b])}}
  return P.filter((_,i)=>keep[i]);
}
const segs=P=>{const o=[];for(let i=1;i<P.length;i++)if(P[i][0]!==P[i-1][0]||P[i][1]!==P[i-1][1])o.push([P[i-1],P[i]]);return o};
function union(paths){const c=new C.Clipper(),o=[];c.AddPaths(paths,ptSubject,true);c.Execute(ctUnion,o,NZ,NZ);return o}
function capsule([[ax,ay],[bx,by]]){                   // one stretch of road, 2R wide with rounded ends
  const t=Math.atan2(by-ay,bx-ax),p=[];for(let i=0;i<=6;i++){const a=t+Math.PI/2+i*Math.PI/6;p.push([ax+R*Math.cos(a),ay+R*Math.sin(a)])}
  for(let i=0;i<=6;i++){const a=t-Math.PI/2+i*Math.PI/6;p.push([bx+R*Math.cos(a),by+R*Math.sin(a)])}return toC(p)}
const ribbon=s=>s.length?union(s.map(capsule)):[];
function offset(paths,d,round=C.JoinType.jtRound){const o=new C.ClipperOffset(2,Math.abs(d)*.0341*U),r=[];o.AddPaths(paths,round,C.EndType.etClosedPolygon);o.Execute(r,d*U);return r}
function cutLines(s,polys,op){                         // parts of the route inside or outside some polygons
  if(!s.length)return[];const c=new C.Clipper(),t=new C.PolyTree();c.AddPaths(s.map(toC),ptSubject,false);c.AddPaths(polys,ptClip,true);c.Execute(op,t,NZ,NZ);
  return C.Clipper.OpenPathsFromPolyTree(t).flatMap(p=>segs(fromC(p)))}
function bestOval(G){                                  // ellipse with the same area and spread as the loop
  let a=area(G);const s=Math.sign(a);let cx=0,cy=0;const n=G.length,ed=f=>{for(let i=0,j=n-1;i<n;j=i++)f(G[j][0],G[j][1],G[i][0],G[i][1])};
  ed((x,y,u,v)=>{const c=x*v-u*y;cx+=(x+u)*c;cy+=(y+v)*c});cx/=6*a;cy/=6*a;let xx=0,yy=0,xy=0;
  ed((x,y,u,v)=>{x-=cx;u-=cx;y-=cy;v-=cy;const c=x*v-u*y;xx+=(x*x+x*u+u*u)*c;yy+=(y*y+y*v+v*v)*c;xy+=(x*v+2*x*y+2*u*v+u*y)*c});
  a*=s;xx*=s/12/a;yy*=s/12/a;xy*=s/24/a;
  const m=(xx+yy)/2,d=hyp((xx-yy)/2,xy);let A=2*Math.sqrt(m+d),B=2*Math.sqrt(Math.max(1e-6,m-d));const w=B/A,k=Math.sqrt(a/(Math.PI*A*B));A*=k;B*=k;
  const t=.5*Math.atan2(2*xy,xx-yy),p=[];for(let i=0;i<360;i++){const q=i*Math.PI/180,x=A*Math.cos(q),y=B*Math.sin(q);p.push([cx+x*Math.cos(t)-y*Math.sin(t),cy+x*Math.sin(t)+y*Math.cos(t)])}
  return{poly:p,width:w,cx,cy,a:A,b:B,t}}
function overlap(p,q){const c=new C.Clipper(),o=[];c.AddPath(toC(p),ptSubject,true);c.AddPath(toC(q),ptClip,true);c.Execute(ctIntersection,o,NZ,NZ);const i=total(o);return i/(Math.abs(area(p))+Math.abs(area(q))-i)}
function boxArea(G){                                   // smallest rectangle around the loop
  const p=[...G].sort((a,b)=>a[0]-b[0]||a[1]-b[1]),half=q=>{const h=[];for(const c of q){while(h.length>1){const[a,b]=h.slice(-2);if((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])>0)break;h.pop()}h.push(c)}return h.slice(0,-1)};
  const H=[...half(p),...half(p.reverse())];let m=Infinity;H.forEach((a,i)=>{const b=H[(i+1)%H.length],l=hyp(b[0]-a[0],b[1]-a[1]);if(!l)return;const ux=(b[0]-a[0])/l,uy=(b[1]-a[1])/l;let x0=1/0,x1=-1/0,y0=1/0,y1=-1/0;for(const[x,y]of H){const s=x*ux+y*uy,t=y*ux-x*uy;x0=Math.min(x0,s);x1=Math.max(x1,s);y0=Math.min(y0,t);y1=Math.max(y1,t)}m=Math.min(m,(x1-x0)*(y1-y0))});return m}
function continuity(P){                                // share of the run not retraced in the opposite direction
  const D=[0];for(let i=1;i<P.length;i++)D.push(D[i-1]+hyp(P[i][0]-P[i-1][0],P[i][1]-P[i-1][1]));const T=D[D.length-1],n=Math.floor(T/20)+1;if(n<8)return 1;
  const Q=[];for(let i=0,k=1;i<n;i++){const d=T*i/(n-1);while(k<P.length-1&&D[k]<d)k++;const s=D[k]-D[k-1],f=s?clamp((d-D[k-1])/s):0;Q.push([P[k-1][0]+f*(P[k][0]-P[k-1][0]),P[k-1][1]+f*(P[k][1]-P[k-1][1])])}
  const H=Q.map((_,i)=>{const a=Q[Math.max(0,i-1)],b=Q[Math.min(n-1,i+1)],l=Math.max(1e-9,hyp(b[0]-a[0],b[1]-a[1]));return[(b[0]-a[0])/l,(b[1]-a[1])/l]});
  const N=22,g=new Map,key=(x,y)=>x+','+y,cell=q=>[Math.floor(q[0]/N),Math.floor(q[1]/N)];Q.forEach((q,i)=>{const k=key(...cell(q));g.has(k)?g.get(k).push(i):g.set(k,[i])});
  let back=0;Q.forEach((q,i)=>{const[a,b]=cell(q);for(let x=a-1;x<=a+1;x++)for(let y=b-1;y<=b+1;y++)for(const j of g.get(key(x,y))||[])if(j!==i&&H[i][0]*H[j][0]+H[i][1]*H[j][1]<-.7&&hyp(q[0]-Q[j][0],q[1]-Q[j][1])<=N){back++;return}});
  return 1-back/n}
function measure(P,L,gap,join){
  const line=simplify(join?[...P,P[0]]:P,2),sg=segs(line),B=ribbon(sg),ground=total(B)/(2*R);
  const outer=B.filter(p=>C.Clipper.Orientation(p)).sort((a,b)=>C.Clipper.Area(b)-C.Clipper.Area(a))[0];if(!outer)return null;
  const lobes=offset([outer],-R*1.05).filter(p=>C.Clipper.Area(p)/U/U>2000).sort((a,b)=>C.Clipper.Area(b)-C.Clipper.Area(a));if(!lobes.length)return null;
  const Gc=lobes[0],G=fromC(Gc),ar=lobes.map(p=>C.Clipper.Area(p)/U/U),per=perim(G),E=bestOval(G),io=overlap(E.poly,G);
  const inner=offset([Gc],-40),cut=inner.length?total(ribbon(cutLines(sg,inner,ctIntersection)))/(2*R):0;
  const edge=[...offset([Gc],2*R),...offset([Gc],-2*R).map(p=>[...p].reverse())];
  const m={P,G,Gc,E,width:E.width,fit:clamp((io-.5)/.5),match:io,smooth:Math.min(1,perim(E.poly)/per),clean:Math.max(0,1-cut/per),one:ar[0]/ar.reduce((a,b)=>a+b),
    closed:join?clamp(1-3*Math.max(0,gap/L-.02)):1,d:2*Math.sqrt(ar[0]/Math.PI)/1000,per,gap,second:(ar[1]||0)/ar[0],rect:ar[0]/boxArea(G),
    laps:cutLines(sg,edge,ctIntersection).reduce((s,p)=>s+len(p),0)/per};
  const share=Math.min(1,per/ground),size=.25+.75*m.d/(m.d+.35),track=per>330&&per<480&&m.width>.3&&m.width<.8&&io>.8;
  m.pick=(m.fit*Math.min(1,m.width/.5)**.5*m.smooth)**.75*m.clean*m.one**.5*(1-.6*(1-share)**2)*m.closed*size*(track?.5:1);return m}
function outside(m,P){
  const out=total(ribbon(cutLines(segs(simplify(P,2)),offset([m.Gc],45),ctDifference)))/(2*R),G=m.G;let reach=0;
  for(const[x,y]of P){let d=1/0,ins=false;for(let i=0,j=G.length-1;i<G.length;j=i++){const[ax,ay]=G[j],[bx,by]=G[i],dx=bx-ax,dy=by-ay,t=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1));d=Math.min(d,hyp(x-ax-t*dx,y-ay-t*dy));if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)ins=!ins}if(!ins&&d>reach)reach=d}
  m.share=m.per/(m.per+out);m.wander=Math.max(0,out-1.5*reach-.03*m.per)/m.per}
function partsOf(m,w){const mi=m.per/MILE;return[
  ['Loop shape',Math.min(1,m.fit/w.tol)**w.round,'How closely it matches its best-fit oval'],
  ['Not too skinny',Math.min(1,m.width/w.cut)**w.skinny,'At least half as wide as it is long'],
  ['Smooth edge',Math.min(1,m.smooth/.9)**w.wiggle,'Few zigzags and spikes'],
  ['Size',mi<5?.92*Math.exp(-w.size*(1-mi/5)):.92+.08*(1-Math.exp(-(mi-5)/5)),'Drops fast when the loop is under 5 miles'],
  ['Run to the loop',1-w.approach*(1-m.share)**1.2,'Little distance spent getting there'],
  ['No wandering',1/(1+w.wander*m.wander),'No aimless extra running'],
  ['Cleanness',m.clean**1.5*(1+w.clean*clamp((m.clean-.9)/.1)),'Nothing cuts through the middle'],
  ['One loop',m.one**.5,'No side loops'],
  ['Closed',m.closed,'Finishes where it started'],
  ['Not a track',1-w.track+w.track*clamp((m.d-.18)/.27),'Bigger than a track'],
  ['Continuity',1+w.cont*clamp((m.cont-.8)/.2),'Never doubles back']]}
function badges(m){const ov=m.fit*Math.min(1,m.width/.5)**.5;return[
  ['Full circle',m.width>=.85&&ov>=.7],['Good egg',m.width>=.6&&m.width<.85&&ov>=.7],['Colossal',m.d>=4.37],['Sizable',m.d>=2.523&&m.d<4.37],
  ['Squeaky clean',m.clean>=.995&&m.one>=.99&&m.share>=.98&&m.smooth>=.8],['Efficient',m.smooth>=.85&&m.share>=.9],['Continuous',m.cont>=.98&&m.share>=.5],
  ['Airtight',m.gap<30&&m.share>=.95],['Groundhog day',m.laps>=2.5],['Lollipop',m.share>.3&&m.share<.7&&ov>=.5],['Figure eight',m.second>=.65],['Block party',m.rect>=.85],['Needle',m.width<.25&&m.d>.5]].filter(b=>b[1]).map(b=>b[0])}
function scoreRoute(ll,w=W){
  const none=(why,P=[])=>({isLoop:false,score:0,badges:[],parts:[],why,P});
  ll=ll.filter((p,i)=>!i||p[0]!==ll[i-1][0]||p[1]!==ll[i-1][1]);if(ll.length<4)return none('This file has no route.');
  const k=111320,la=ll.reduce((s,p)=>s+p[0],0)/ll.length,lo=ll.reduce((s,p)=>s+p[1],0)/ll.length,q=Math.cos(la*Math.PI/180),P=ll.map(p=>[(p[1]-lo)*k*q,(p[0]-la)*k]),L=len(P);
  if(L<300)return none('This route is too short to score.',P);
  const gap=hyp(P[0][0]-P[P.length-1][0],P[0][1]-P[P.length-1][1]),f=[measure(P,L,gap,false),measure(P,L,gap,true)].filter(Boolean);
  if(!f.length)return none('There is no loop in this route.',P);
  const m=f.length>1&&f[1].pick>f[0].pick?f[1]:f[0];m.cont=continuity(P);outside(m,P);
  const parts=partsOf(m,w),raw=Math.min(1,parts.reduce((a,p)=>a*p[1],1)/NORM),oval=w.circ*raw*clamp((m.fit-.65)/.25),score=(100-w.circ)*(1-(1-raw)**w.gen)+oval;
  const why=m.d<=.32?'This looks like a track or a tiny circuit.':m.per/MILE<.75?'The loop is too small to count.':m.share<.4?'Most of this run is outside the loop.':m.width<.15?'It is too thin to count as a loop.':m.closed<.7?'The loop never closes.':score<20?'It is too messy to call a loop.':'';
  return{isLoop:!why,score,badges:badges(m),parts,why,P,oval:m.E,match:m.match,width:m.width,miles:L/MILE,lap:m.per/MILE,ovalPts:oval}}
return{scoreRoute,W}})();
if(typeof module!=='undefined')module.exports=LoopScore;
