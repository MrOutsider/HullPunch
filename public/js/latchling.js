// Ported Latchling Stage I procedural rig, skeleton, IK, geometry and
// animations from models/latchling.html — the standalone WebGL specimen viewer.
// Wrapped as a THREE.js SkinnedMesh rig so Hull Punch can field it as a
// ground-crawling enemy that leaps at players.
import * as THREE from '../vendor/three.module.js';

/* ================= MATH ================= */
const TAU=Math.PI*2;
const clamp=(x,a,b)=>x<a?a:(x>b?b:x);
const mix=(a,b,t)=>a+(b-a)*t;
const sstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
const V={
  add:(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]],
  sub:(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],
  mul:(a,s)=>[a[0]*s,a[1]*s,a[2]*s],
  dot:(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
  cross:(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],
  len:(a)=>Math.hypot(a[0],a[1],a[2]),
  norm:(a)=>{const l=Math.hypot(a[0],a[1],a[2]);return l>1e-9?[a[0]/l,a[1]/l,a[2]/l]:[0,1,0];},
  lerp:(a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t),mix(a[2],b[2],t)],
  madd:(a,b,s)=>[a[0]+b[0]*s,a[1]+b[1]*s,a[2]+b[2]*s]
};
const Q={
  id:[0,0,0,1],
  mul:(a,b)=>{const ax=a[0],ay=a[1],az=a[2],aw=a[3],bx=b[0],by=b[1],bz=b[2],bw=b[3];
    return [aw*bx+ax*bw+ay*bz-az*by,aw*by-ax*bz+ay*bw+az*bx,aw*bz+ax*by-ay*bx+az*bw,aw*bw-ax*bx-ay*by-az*bz];},
  inv:(q)=>[-q[0],-q[1],-q[2],q[3]],
  qx:(a)=>{const s=Math.sin(a/2),c=Math.cos(a/2);return [s,0,0,c];},
  qy:(a)=>{const s=Math.sin(a/2),c=Math.cos(a/2);return [0,s,0,c];},
  qz:(a)=>{const s=Math.sin(a/2),c=Math.cos(a/2);return [0,0,s,c];},
  rot:(q,v)=>{const x=q[0],y=q[1],z=q[2],w=q[3];
    const cx=y*v[2]-z*v[1],cy=z*v[0]-x*v[2],cz=x*v[1]-y*v[0];
    const ccx=y*cz-z*cy,ccy=z*cx-x*cz,ccz=x*cy-y*cx;
    return [v[0]+2*(w*cx+ccx),v[1]+2*(w*cy+ccy),v[2]+2*(w*cz+ccz)];},
  basis:(ydir,zhint)=>{
    const y=V.norm(ydir); let x=V.cross(y,zhint);
    if(V.len(x)<0.08){x=V.cross(y,[0,0,1]);if(V.len(x)<0.08)x=V.cross(y,[1,0,0]);}
    x=V.norm(x); const z=V.cross(x,y);
    const r00=x[0],r10=x[1],r20=x[2],r01=y[0],r11=y[1],r21=y[2],r02=z[0],r12=z[1],r22=z[2];
    const tr=r00+r11+r22; let S;
    if(tr>0){S=Math.sqrt(tr+1)*2;return [(r21-r12)/S,(r02-r20)/S,(r10-r01)/S,0.25*S];}
    if(r00>r11&&r00>r22){S=Math.sqrt(1+r00-r11-r22)*2;return [0.25*S,(r01+r10)/S,(r02+r20)/S,(r21-r12)/S];}
    if(r11>r22){S=Math.sqrt(1+r11-r00-r22)*2;return [(r01+r10)/S,0.25*S,(r12+r21)/S,(r02-r20)/S];}
    S=Math.sqrt(1+r22-r00-r11)*2;return [(r02+r20)/S,(r12+r21)/S,0.25*S,(r10-r01)/S];
  },
  toM4:(q,pos)=>{const x=q[0],y=q[1],z=q[2],w=q[3];
    const x2=x+x,y2=y+y,z2=z+z,xx=x*x2,yy=y*y2,zz=z*z2,xy=x*y2,xz=x*z2,yz=y*z2,wx=w*x2,wy=w*y2,wz=w*z2;
    const m00=1-(yy+zz),m01=xy-wz,m02=xz+wy,m10=xy+wz,m11=1-(xx+zz),m12=yz-wx,m20=xz-wy,m21=yz+wx,m22=1-(xx+yy);
    return [m00,m10,m20,0, m01,m11,m21,0, m02,m12,m22,0, pos[0],pos[1],pos[2],1];}
};
const M4={
  mul:(a,b)=>{const o=new Array(16);
    for(let c=0;c<4;c++)for(let r=0;r<4;r++)o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];
    return o;},
  point:(m,p)=>[m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]],
  perspective:(fovy,aspect,near,far)=>{const f=1/Math.tan(fovy/2),nf=1/(near-far);
    return [f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0];},
  lookAt:(eye,target,up)=>{const z=V.norm(V.sub(eye,target));const x=V.norm(V.cross(up,z));const y=V.cross(z,x);
    return [x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0, -V.dot(x,eye),-V.dot(y,eye),-V.dot(z,eye),1];},
  invRigid:(m)=>{
    const r00=m[0],r10=m[1],r20=m[2],r01=m[4],r11=m[5],r21=m[6],r02=m[8],r12=m[9],r22=m[10];
    const tx=m[12],ty=m[13],tz=m[14];
    return [r00,r01,r02,0, r10,r11,r12,0, r20,r21,r22,0,
      -(r00*tx+r10*ty+r20*tz), -(r01*tx+r11*ty+r21*tz), -(r02*tx+r12*ty+r22*tz), 1];
  },
  scaled:(m,s)=>[m[0]*s,m[1]*s,m[2]*s,0, m[4]*s,m[5]*s,m[6]*s,0, m[8]*s,m[9]*s,m[10]*s,0, m[12],m[13],m[14],1],
  scaleLocal:(m,sx,sy,sz)=>[m[0]*sx,m[1]*sx,m[2]*sx,0, m[4]*sy,m[5]*sy,m[6]*sy,0, m[8]*sz,m[9]*sz,m[10]*sz,0, m[12],m[13],m[14],1]
};
function nrmRot(m,n){return [m[0]*n[0]+m[4]*n[1]+m[8]*n[2], m[1]*n[0]+m[5]*n[1]+m[9]*n[2], m[2]*n[0]+m[6]*n[1]+m[10]*n[2]];}

/* ================= GEOMETRY BUILDERS ================= */
function finish(pos,shade,idx){
  const n=pos.length/3,nrm=new Float32Array(pos.length);
  for(let t=0;t<idx.length;t+=3){
    const i0=idx[t],i1=idx[t+1],i2=idx[t+2];
    const ax=pos[i1*3]-pos[i0*3],ay=pos[i1*3+1]-pos[i0*3+1],az=pos[i1*3+2]-pos[i0*3+2];
    const bx=pos[i2*3]-pos[i0*3],by=pos[i2*3+1]-pos[i0*3+1],bz=pos[i2*3+2]-pos[i0*3+2];
    const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx;
    nrm[i0*3]+=nx;nrm[i0*3+1]+=ny;nrm[i0*3+2]+=nz;
    nrm[i1*3]+=nx;nrm[i1*3+1]+=ny;nrm[i1*3+2]+=nz;
    nrm[i2*3]+=nx;nrm[i2*3+1]+=ny;nrm[i2*3+2]+=nz;
  }
  for(let i=0;i<n;i++){const x=nrm[i*3],y=nrm[i*3+1],z=nrm[i*3+2],l=Math.hypot(x,y,z);
    if(l<1e-10){nrm[i*3]=0;nrm[i*3+1]=1;nrm[i*3+2]=0;}else{nrm[i*3]=x/l;nrm[i*3+1]=y/l;nrm[i*3+2]=z/l;}}
  return {pos:new Float32Array(pos),nrm,shade:new Float32Array(shade),idx:new Uint16Array(idx),count:idx.length};
}
function buildSurface(R,K,fn,opts){
  opts=opts||{};const capS=opts.capStart!==false,capE=opts.capEnd!==false;
  const pos=[],sh=[],idx=[];
  for(let j=0;j<R;j++)for(let k=0;k<K;k++){const d=fn(j,k);pos.push(d[0],d[1],d[2]);sh.push(d[3]===undefined?1:d[3]);}
  for(let j=0;j<R-1;j++)for(let k=0;k<K;k++){
    const k2=(k+1)%K,a=j*K+k,b=(j+1)*K+k,c=j*K+k2,d=(j+1)*K+k2;
    idx.push(a,b,c,b,d,c);
  }
  if(capS){let sx=0,sy=0,sz=0,ss=0;for(let k=0;k<K;k++){sx+=pos[k*3];sy+=pos[k*3+1];sz+=pos[k*3+2];ss+=sh[k];}
    const ci=pos.length/3;pos.push(sx/K,sy/K,sz/K);sh.push(ss/K);
    for(let k=0;k<K;k++){const k2=(k+1)%K;idx.push(ci,k,k2);}}
  if(capE){const b0=(R-1)*K;let sx=0,sy=0,sz=0,ss=0;
    for(let k=0;k<K;k++){sx+=pos[(b0+k)*3];sy+=pos[(b0+k)*3+1];sz+=pos[(b0+k)*3+2];ss+=sh[b0+k];}
    const ci=pos.length/3;pos.push(sx/K,sy/K,sz/K);sh.push(ss/K);
    for(let k=0;k<K;k++){const k2=(k+1)%K;idx.push(ci,b0+k2,b0+k);}}
  return finish(pos,sh,idx);
}
// loft along +Y with radius function r(t,th), elliptical multipliers, offsets cx(t),cz(t)
function loftL(o){
  const R=o.R||12,K=o.K||12,y0=o.y0,y1=o.y1,dy=y1-y0;
  const rf=typeof o.r==='function'?o.r:()=>o.r;
  const ax=o.rxMul??1,az=o.rzMul??1;
  const cx=o.cx||(()=>0),cz=o.cz||(()=>0),sh=typeof o.shade==='function'?o.shade:(()=>o.shade===undefined?1:o.shade);
  return buildSurface(R,K,(j,k)=>{
    const t=j/(R-1),th=k/K*TAU,r=rf(t,th),cs=Math.cos(th),sn=Math.sin(th);
    return [cx(t,th)+cs*r*ax, y0+dy*t, cz(t,th)+sn*r*az, sh(t,th)];
  },{capStart:o.capStart!==false,capEnd:o.capEnd!==false});
}
function ellipsoid(cx,cy,cz,rx,ry,rz,o){
  o=o||{};const R=o.R||10,K=o.K||14,rib=o.rib||0,rf=o.ribFreq||3,ph=o.phase||0,str=o.strand||0,sf=o.strandFreq||3,tw=o.twist||0;
  return buildSurface(R,K,(j,k)=>{
    const t=j/(R-1),th=k/K*TAU,phi=-Math.PI/2+t*Math.PI,cp=Math.cos(phi),sp=Math.sin(phi);
    const rv=rib?Math.cos(t*TAU*rf+ph):0,sv=str?Math.cos(sf*th+tw*t*TAU):0;
    const m=1+rib*rv+str*sv;
    const x=cx+cp*Math.cos(th)*rx*m,y=cy+sp*ry*(1+rib*rv*0.7),z=cz+cp*Math.sin(th)*rz*m;
    const sh=rib||str?0.60+0.40*clamp(0.55+0.55*rv+0.28*sv,0,1):1;
    return [x,y,z,sh];
  },{capStart:false,capEnd:false});
}
function catmull(p0,p1,p2,p3,t){const t2=t*t,t3=t2*t;
  return 0.5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t2+(-p0+3*p1-3*p2+p3)*t3);}
function sampleSpline(pts,R){const n=pts.length,out=[];
  for(let j=0;j<R;j++){const u=(j/(R-1))*(n-1);const i=Math.min(Math.floor(u),n-2);const t=u-i;
    const p0=pts[Math.max(i-1,0)],p1=pts[i],p2=pts[i+1],p3=pts[Math.min(i+2,n-1)];
    out.push([catmull(p0[0],p1[0],p2[0],p3[0],t),catmull(p0[1],p1[1],p2[1],p3[1],t),catmull(p0[2],p1[2],p2[2],p3[2],t)]);}
  return out;}
function sweep(ctrl,radii,o){
  o=o||{};const R=o.R||Math.max(ctrl.length*2,8),K=o.K||10,ref=o.ref||[0,0,1];
  const pts=sampleSpline(ctrl,R),frames=[];
  for(let j=0;j<R;j++){
    const p0=pts[Math.max(j-1,0)],p1=pts[Math.min(j+1,R-1)];
    const T=V.norm(V.sub(p1,p0));
    let U=V.cross(T,ref);
    if(V.len(U)<0.06){U=V.cross(T,[1,0,0]);if(V.len(U)<0.06)U=V.cross(T,[0,1,0]);}
    U=V.norm(U);const Vv=V.cross(U,T);
    frames.push({c:pts[j],U,V:Vv});
  }
  const getR=(t)=>{if(typeof radii==='function')return radii(t);
    if(Array.isArray(radii)){const u=t*(radii.length-1),i=Math.min(Math.floor(u),radii.length-2);return mix(radii[i],radii[i+1],u-i);}
    return radii;};
  const rxM=o.rxMul??1,rzM=o.rzMul??1;
  return buildSurface(R,K,(j,k)=>{
    const t=j/(R-1),th=k/K*TAU,fr=frames[j],cs=Math.cos(th),sn=Math.sin(th),r=getR(t);
    const br=o.bump?o.bump(t,th):1;
    const sh=o.shade?(typeof o.shade==='function'?o.shade(t,th):o.shade):1;
    return [fr.c[0]+fr.U[0]*cs*r*rxM*br+fr.V[0]*sn*r*rzM*br,
            fr.c[1]+fr.U[1]*cs*r*rxM*br+fr.V[1]*sn*r*rzM*br,
            fr.c[2]+fr.U[2]*cs*r*rxM*br+fr.V[2]*sn*r*rzM*br, sh];
  },{capStart:o.capStart!==false,capEnd:o.capEnd!==false});
}
function sampleTable(xs,ys,x){
  if(x<=xs[0])return ys[0];if(x>=xs[xs.length-1])return ys[ys.length-1];
  for(let i=0;i<xs.length-1;i++)if(x<=xs[i+1]){const t=(x-xs[i])/(xs[i+1]-xs[i]);return mix(ys[i],ys[i+1],t*t*(3-2*t));}
  return ys[ys.length-1];
}
function xform(g,m){
  const p=new Float32Array(g.pos.length),n=new Float32Array(g.nrm.length);
  for(let i=0;i<p.length;i+=3){
    const x=g.pos[i],y=g.pos[i+1],z=g.pos[i+2];
    p[i]=m[0]*x+m[4]*y+m[8]*z+m[12]; p[i+1]=m[1]*x+m[5]*y+m[9]*z+m[13]; p[i+2]=m[2]*x+m[6]*y+m[10]*z+m[14];
    const nn=nrmRot(m,[g.nrm[i],g.nrm[i+1],g.nrm[i+2]]),l=Math.hypot(nn[0],nn[1],nn[2])||1;
    n[i]=nn[0]/l;n[i+1]=nn[1]/l;n[i+2]=nn[2]/l;
  }
  return {pos:p,nrm:n,shade:g.shade,idx:g.idx,count:g.count};
}

/* ================= SKELETON REST POSE ================= */
const bones=[],B={},restM=[],restInv=[],restQ=[],restP=[];
function bone(name,parent,wp,wq,len,type){
  const i=bones.length,pi=parent!==null?B[parent]:-1;
  const lp=pi<0?wp.slice():M4.point(restInv[pi],wp);
  const lq=pi<0?wq.slice():Q.mul(Q.inv(restQ[pi]),wq);
  restP[i]=wp.slice();restQ[i]=wq.slice();restM[i]=Q.toM4(wq,wp);restInv[i]=M4.invRigid(restM[i]);
  bones.push({name,index:i,parent:pi,localPos:lp,localRestQ:lq,length:len,type});
  B[name]=i;return i;
}
const IDQ=Q.id;
bone('root',null,[0,0.45,0],IDQ,0.28,'root');
bone('body0','root',[0,0.50,-0.42],IDQ,0.24,'body');
bone('body1','body0',[0,0.515,-0.20],IDQ,0.24,'body');
bone('body2','body1',[0,0.525,0.04],IDQ,0.26,'body');
bone('thorax','body2',[0,0.53,0.30],IDQ,0.24,'body');

// hood lobes (mandible cowl)
const HOOD_PTS=(s)=>[[s*0.095,0.570,0.44],[s*0.185,0.605,0.58],[s*0.205,0.600,0.72],[s*0.145,0.560,0.83],[s*0.045,0.525,0.895]];
const hoodDirR=V.norm(V.sub(HOOD_PTS(1)[4],HOOD_PTS(1)[0]));
bone('hoodR','thorax',[0.095,0.570,0.44],Q.basis(hoodDirR,[0,0,1]),0.40,'hood');
bone('hoodL','thorax',[-0.095,0.570,0.44],Q.basis([-hoodDirR[0],hoodDirR[1],hoodDirR[2]],[0,0,1]),0.40,'hood');
bone('prob','thorax',[0,0.455,0.46],Q.basis([0,-0.06,1],[0,1,0]),0.30,'prob');
bone('lungR','body1',[0.122,0.628,-0.155],IDQ,0.22,'lung');
bone('lungL','body1',[-0.122,0.628,-0.155],IDQ,0.22,'lung');

// legs: explicit rest joints (right side; mirrored for left)
const LEG_DEF=[
  {P0:[0.195,0.505,-0.34],P1:[0.330,0.560,-0.40],P2:[0.600,0.990,-0.60],P3:[0.720,0.340,-0.80],P4:[0.880,0.020,-0.96],par:'body0'},
  {P0:[0.205,0.515,-0.14],P1:[0.350,0.570,-0.16],P2:[0.740,1.050,-0.26],P3:[0.860,0.350,-0.36],P4:[1.020,0.020,-0.44],par:'body1'},
  {P0:[0.205,0.520,0.08],P1:[0.350,0.570,0.12],P2:[0.760,1.020,0.24],P3:[0.880,0.330,0.30],P4:[1.040,0.020,0.38],par:'body2'},
  {P0:[0.190,0.520,0.30],P1:[0.330,0.560,0.38],P2:[0.600,0.940,0.62],P3:[0.720,0.330,0.74],P4:[0.860,0.020,0.90],par:'thorax'}
];
const LEGS=[];
function solveIK(A,T,l1,l2,pole){
  const dv=V.sub(T,A);let d=V.len(dv);
  const u=d>1e-5?V.mul(dv,1/d):[0,-1,0];
  d=clamp(d,Math.abs(l1-l2)+0.02,l1+l2-0.004);
  const C=V.madd(A,u,d);
  let p=V.madd(pole,u,-V.dot(pole,u));
  if(V.len(p)<1e-4){p=V.cross(u,[1,0,0]);if(V.len(p)<1e-4)p=V.cross(u,[0,0,1]);}
  p=V.norm(p);
  const a=(l1*l1-l2*l2+d*d)/(2*d);
  const h=Math.sqrt(Math.max(0,l1*l1-a*a));
  const Bp=V.add(V.madd(A,u,a),V.mul(p,h));
  return {A,B:Bp,C,dirU:V.norm(V.sub(Bp,A)),dirL:V.norm(V.sub(C,Bp))};
}
for(let si=0;si<2;si++){
  const n=si?'R':'L',s=si?1:-1;
  for(let i=0;i<4;i++){
    const d=LEG_DEF[i];
    const mir=(p)=>[s*p[0],p[1],p[2]];
    const P0=mir(d.P0),P1=mir(d.P1),P2=mir(d.P2),P3=mir(d.P3),P4=mir(d.P4);
    const d0=V.norm(V.sub(P1,P0)),d1=V.norm(V.sub(P2,P1)),d2=V.norm(V.sub(P3,P2)),d3=V.norm(V.sub(P4,P3));
    const L0=V.len(V.sub(P1,P0)),L1=V.len(V.sub(P2,P1)),L2=V.len(V.sub(P3,P2)),L3=V.len(V.sub(P4,P3));
    const u=V.norm(V.sub(P3,P1));const rel=V.sub(P2,P1);const pole=V.norm(V.sub(rel,V.mul(u,V.dot(rel,u))));
    const q0=Q.basis(d0,[0,0,1]),q1=Q.basis(d1,[0,0,1]),q2=Q.basis(d2,[0,0,1]),q3=Q.basis(d3,[0,0,1]);
    const cn='c'+n+i,fn='f'+n+i,tn='t'+n+i,kn='k'+n+i;
    const idx=si*4+i;
    const leg={idx,side:si,sign:s,pair:i,par:d.par,P0,P1,P2,P3,P4,L0,L1,L2,L3,q0,q1,q2,q3,pole,
      coxa:cn,femur:fn,tibia:tn,claw:kn,clawRel:Q.mul(Q.inv(q2),q3),dirClaw:d3};
    LEGS.push(leg);
    bone(cn,d.par,P0,q0,L0,'leg');
    bone(fn,cn,P1,q1,L1,'leg');
    bone(tn,fn,P2,q2,L2,'leg');
    bone(kn,tn,P3,q3,L3,'claw');
  }
}
// tail: 12 rest segments resampled by arc length from a curled spline + blade
const TAIL_CTRL=[
  [0.00,0.475,-0.50],[0.02,0.405,-0.72],[0.10,0.415,-0.96],[0.24,0.550,-1.16],
  [0.42,0.780,-1.28],[0.60,1.050,-1.28],[0.74,1.310,-1.17],[0.77,1.550,-0.98],[0.68,1.720,-0.78]
];
const TAIL_N=12;
const TAIL_P=[],TAIL_L=[];let TAIL_BLADE_L=0.34,TAIL_BLADE_Q=null,TAIL_BLADE_P=null;
(function(){
  const dense=sampleSpline(TAIL_CTRL,140);
  const cum=[0];for(let i=1;i<dense.length;i++)cum.push(cum[i-1]+V.len(V.sub(dense[i],dense[i-1])));
  const total=cum[cum.length-1];
  const at=(s)=>{let i=1;while(i<cum.length-1&&cum[i]<s)i++;const t=(s-cum[i-1])/Math.max(1e-6,cum[i]-cum[i-1]);
    return V.lerp(dense[i-1],dense[i],t);};
  for(let k=0;k<=TAIL_N;k++)TAIL_P.push(at(total*k/TAIL_N));
  const dLast=V.norm(V.sub(TAIL_P[TAIL_N],TAIL_P[TAIL_N-1]));
  for(let i=0;i<TAIL_N;i++){
    const d=V.norm(V.sub(TAIL_P[i+1],TAIL_P[i]));
    TAIL_L.push(V.len(V.sub(TAIL_P[i+1],TAIL_P[i])));
    const q=Q.basis(d,[0,1,0]);
    bone('tail'+i,i===0?'body0':'tail'+(i-1),TAIL_P[i],q,TAIL_L[i],'tail');
  }
  TAIL_BLADE_Q=Q.basis(dLast,[0,1,0]);TAIL_BLADE_P=TAIL_P[TAIL_N];
  bone('tailBlade','tail'+(TAIL_N-1),TAIL_BLADE_P,TAIL_BLADE_Q,TAIL_BLADE_L,'claw');
})();
const NB=bones.length;

/* ================= PARTS (SKINNED) ================= */
let parts = [];
let totalVerts = 0;
function addSkin(geo, names, wfn, mat){
  const bi = names.map(n => B[n]);
  const n = geo.pos.length / 3, w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++){
    let ws;
    if (wfn) ws = wfn([geo.pos[i*3], geo.pos[i*3+1], geo.pos[i*3+2]]);
    else ws = [1];
    let s = 0;
    for (let k = 0; k < ws.length; k++) s += ws[k];
    if (s < 1e-6) { ws = [1]; s = 1; }
    for (let k = 0; k < Math.min(4, ws.length); k++) w[i*4+k] = ws[k] / s;
  }
  parts.push({ bi: bi.slice(0, 4), geo, w, mat });
  totalVerts += n;
}
function addRigid(geo, bn, mat){ addSkin(geo, [bn], null, mat); }

const sideName = ['L', 'R'];
function bodyW(p){
  const z = p[2];
  const b0 = -0.31, b1 = -0.08, b2 = 0.17, h = 0.10;
  const s0 = sstep(b0 - h, b0 + h, z), s1 = sstep(b1 - h, b1 + h, z), s2 = sstep(b2 - h, b2 + h, z);
  return [1 - s0, s0 * (1 - s1), s1 * (1 - s2), s2];
}
const BODY_BONES = ['body0', 'body1', 'body2', 'thorax'];
function bodyBoneForZ(z){ return z < -0.31 ? 'body0' : z < -0.08 ? 'body1' : z < 0.17 ? 'body2' : 'thorax'; }

function buildMeshes(){
  /* ---- main body loft along Z ---- */
  const BRX=z=>sampleTable([-0.60,-0.52,-0.36,-0.14,0.06,0.26,0.42,0.54],[0.030,0.110,0.192,0.230,0.238,0.230,0.182,0.070],z);
  const BRY=z=>sampleTable([-0.60,-0.52,-0.36,-0.14,0.06,0.26,0.42,0.54],[0.028,0.068,0.108,0.126,0.130,0.124,0.098,0.042],z);
  const BCY=z=>sampleTable([-0.60,-0.52,-0.36,-0.14,0.06,0.26,0.42,0.54],[0.465,0.487,0.505,0.522,0.530,0.532,0.530,0.522],z);
  const bodyGeo=buildSurface(34,26,(j,k)=>{
    const t=j/33,z=mix(-0.60,0.54,t),th=k/26*TAU;
    const cs=Math.cos(th),sn=Math.sin(th);
    const csP=Math.sign(cs)*Math.pow(Math.abs(cs),0.86);
    const snP=Math.sign(sn)*Math.pow(Math.abs(sn),0.90);
    const rx=BRX(z),ry=BRY(z),cy=BCY(z);
    const rib=Math.cos(TAU*(z+0.60)/0.094+0.55*Math.sin(z*5.0))*sstep(-0.58,-0.34,z)*(1-sstep(0.37,0.53,z));
    const strand=0.024*Math.cos(7*th+2.2*z)+0.014*Math.cos(4*th-3.1*z+0.8);
    const m=1+0.085*rib+strand;
    const dorsal=0.022*Math.pow(Math.max(0,sn),4);
    const x=csP*rx*m;
    const y=cy+(sn>0?snP*ry*(1.0+0.085*rib)+dorsal:snP*ry*0.84*m);
    const sh=0.48+0.52*clamp(0.50+0.62*rib+0.32*Math.cos(7*th+2.2*z),0,1);
    return [x,y,z,sh];
  },{capStart:true,capEnd:true});
  addSkin(bodyGeo,BODY_BONES,bodyW,'flesh');

  /* ---- dorsal crest spines ---- */
  for(let i=0;i<9;i++){
    const z=-0.44+i*0.105;
    const yt=BCY(z)+BRY(z)*(1.02+0.06);
    const g=sweep([[0,yt-0.025,z],[0,yt+0.055,z-0.028],[0,yt+0.118-0.005*i,z-0.085]],
      [0.044-i*0.002,0.030,0.0025],{R:9,K:8,ref:[1,0,0],rxMul:1.3,rzMul:0.55,shade:0.94});
    addRigid(g,bodyBoneForZ(z),'flesh');
  }

  /* ---- lungs (breathing sacs) ---- */
  for(let si=0;si<2;si++){
    const nm=si?'lungR':'lungL';
    const g=ellipsoid(0,0,0,0.112,0.080,0.250,{R:14,K:18,rib:0.095,ribFreq:5,strand:0.060,strandFreq:5,phase:si*1.3,twist:1.4});
    addRigid(xform(g,restM[B[nm]]),nm,'lung');
  }

  /* ---- hood lobes + inner membrane ---- */
  for(let si=0;si<2;si++){
    const s=si?1:-1,nm=si?'hoodR':'hoodL';
    const ctrl=HOOD_PTS(s);
    const rad=t=>sampleTable([0,0.14,0.40,0.66,0.86,1],[0.040,0.086,0.100,0.080,0.046,0.006],t);
    const g=sweep(ctrl,rad,{R:26,K:14,ref:[0,1,0],rxMul:1.0,rzMul:0.90,
      bump:(t,th)=>1+0.105*Math.cos(t*Math.PI*16)+0.06*Math.cos(5*th+t*7.0)+0.025*Math.cos(3*th-t*4.5),
      shade:(t,th)=>{const rb=Math.cos(t*Math.PI*16),st=Math.cos(5*th+t*7.0);return 0.50+0.50*clamp(0.50+0.60*rb+0.34*st,0,1);}
    });
    addRigid(g,nm,'flesh');
    // inner wet membrane lip
    const ctrl2=ctrl.map((p,i)=>[p[0]-s*(0.048+0.010*Math.sin(i*1.3)),p[1]-0.014,p[2]-0.010]);
    const g2=sweep(ctrl2,(t)=>sampleTable([0,0.18,0.45,0.72,0.9,1],[0.022,0.046,0.058,0.048,0.030,0.006],t),{R:20,K:12,ref:[0,1,0],rxMul:0.85,rzMul:0.8,
      bump:(t,th)=>1+0.06*Math.cos(t*Math.PI*12+1.0),shade:0.88});
    addRigid(g2,nm,'membrane');
    // small hooked fangs on hood outer edge
    for(let f=0;f<2;f++){
      const u=0.55+f*0.2;const ix=Math.round(u*(ctrl.length-1));
      const p=ctrl[ix];
      const fg=sweep([[p[0]+s*0.082,p[1]-0.020,p[2]],[p[0]+s*0.118,p[1]-0.080,p[2]+0.02],[p[0]+s*0.095,p[1]-0.160,p[2]+0.065]],
        [0.025,0.017,0.002],{R:9,K:8,ref:[1,0,0],rxMul:0.9,rzMul:0.9});
      addRigid(fg,nm,'claw');
    }
  }
  /* ---- proboscis / ovipositor ---- */
  {
    const g=loftL({y0:-0.03,y1:0.34,R:16,K:12,r:(t,th)=>{
      const base=sampleTable([0,0.14,0.42,0.72,0.9,1],[0.048,0.056,0.052,0.045,0.040,0.018],t);
      return base*(1+0.085*Math.cos(t*Math.PI*9)+0.04*Math.cos(4*th+t*5.0));
    },rzMul:0.86,shade:(t,th)=>0.6+0.4*clamp(0.55+0.55*Math.cos(t*Math.PI*9),0,1)});
    addRigid(xform(g,restM[B.prob]),'prob','membrane');
    // inner throat
    const g2=loftL({y0:0.30,y1:0.37,R:4,K:12,r:(t,th)=>0.026*(1+0.2*t),rzMul:0.86,shade:0.4});
    addRigid(xform(g2,restM[B.prob]),'prob','tendon');
  }

  /* ---- legs ---- */
  function limbSeg(L,rA,rB,rC,o){
    o=o||{};
    const ribs=o.ribs||4,ph=o.phase||0,bow=o.bow||0;
    return loftL({y0:o.y0??-0.035,y1:L+(o.y1??0.045),R:14,K:10,r:(t,th)=>{
      const base=sampleTable([0,0.12,0.46,0.82,1],[rA*0.90,rA*1.04,rB*0.92,mix(rB,rC,0.62),rC*1.08],t);
      const rb=0.155*Math.cos(t*Math.PI*ribs+ph)*Math.sin(Math.PI*clamp(t*1.25,0,1));
      const st=0.075*Math.cos(4*th+t*4.5+ph)+0.03*Math.cos(3*th-t*2.2);
      return base*(1+rb+st);
    },rxMul:0.95,rzMul:0.88,cz:(t)=>bow*Math.sin(Math.PI*clamp(t,0,1)),
      shade:(t,th)=>{const rb=Math.cos(t*Math.PI*ribs+ph),st=Math.cos(4*th+t*4.5+ph);return 0.48+0.52*clamp(0.50+0.62*rb+0.30*st,0,1);}});
  }
  function jointBall(P,r,bA,bB,dirB,mat,o){
    o=o||{};
    // lumpy knuckle stretched along the outgoing bone direction
    const g0=ellipsoid(0,0,0,r,r*(o.long||1.35),r*0.94,{R:10,K:14,rib:0.10,ribFreq:2,phase:o.phase||0,strand:0.05,strandFreq:3});
    const g=xform(g0,Q.toM4(Q.basis(dirB,[0,0,1]),P));
    addSkin(g,[bA,bB],(p)=>{
      const t=sstep(-r*1.25,r*1.25,V.dot(V.sub(p,P),dirB));
      return [1-t,t];
    },mat);
  }
  for(const L of LEGS){
    const {P0,P1,P2,P3,P4,L0,L1,L2,L3,coxa,femur,tibia,claw,par,dirClaw,pair}=L;
    // hip socket on body
    const hip=ellipsoid(P0[0],P0[1],P0[2],0.086,0.074,0.088,{R:9,K:14,rib:0.085,ribFreq:2,phase:pair*0.7+(L.side?1:0)});
    addRigid(hip,par,'pale');
    // coxa
    addRigid(xform(limbSeg(L0,0.068,0.058,0.060,{ribs:2,y0:-0.03,y1:0.03}),restM[B[coxa]]),coxa,'flesh');
    jointBall(P1,0.062,coxa,femur,V.norm(V.sub(P2,P1)),'pale',{phase:0.3,long:1.25});
    // femur
    addRigid(xform(limbSeg(L1,0.058,0.039,0.052,{ribs:5,bow:0.026}),restM[B[femur]]),femur,'flesh');
    jointBall(P2,0.066,femur,tibia,V.norm(V.sub(P3,P2)),'pale',{phase:1.1,long:1.45});
    // tibia
    addRigid(xform(limbSeg(L2,0.050,0.032,0.037,{ribs:6,bow:-0.020}),restM[B[tibia]]),tibia,'flesh');
    jointBall(P3,0.047,tibia,claw,dirClaw,'pale',{phase:2.0,long:1.3});
    // claw talon (sweep in claw bone local frame, curved + tapered)
    const cg=sweep([[0,-0.02,0],[0,L3*0.30,0.004],[0,L3*0.62,0.012],[0,L3*0.88,-0.016],[0,L3,-0.055]],
      (t)=>sampleTable([0,0.16,0.34,0.58,0.80,1],[0.042,0.039,0.032,0.023,0.013,0.0012],t),
      {R:14,K:10,ref:[1,0,0],rxMul:0.80,rzMul:1.15,
        bump:(t,th)=>1+0.055*Math.cos(t*Math.PI*5+th*2.0)*Math.sin(Math.PI*Math.min(1,t*1.2)),
        shade:(t)=>1.0-0.5*t*t});
    addRigid(xform(cg,restM[B[claw]]),claw,'claw');
    // tendon ridge along femur & tibia (raised cord)
    const trg=(len,rr,ph)=>{const pts=[];for(let q=0;q<=4;q++){const t=q/4;pts.push([0,len*t+(q===0?-0.03:0)+(q===4?0.02:0),rr]);}
      return sweep(pts,(t)=>0.017*Math.sin(Math.PI*t)+0.003,{R:12,K:8,ref:[1,0,0],rxMul:1.0,rzMul:0.72,shade:0.95});};
    addRigid(xform(trg(L1,0.034,0.0),restM[B[femur]]),femur,'tendon');
    addRigid(xform(trg(L2,0.027,0.0),restM[B[tibia]]),tibia,'tendon');
  }

  /* ---- tail segments ---- */
  for(let i=0;i<TAIL_N;i++){
    const t0=i/TAIL_N,t1=(i+1)/TAIL_N,L=TAIL_L[i];
    const R0=mix(0.092,0.036,Math.pow(t0,0.85)),R1=mix(0.092,0.036,Math.pow(t1,0.85));
    const g=loftL({y0:-0.035,y1:L+0.045,R:10,K:12,r:(t,th)=>{
      const base=sampleTable([0,0.14,0.5,0.86,1],[R0*1.13,R0*1.03,mix(R0,R1,0.5)*0.86,R1*0.98,R1*1.12],t);
      return base*(1+0.085*Math.cos(t*Math.PI*3+i*0.4)+0.052*Math.cos(4*th+t*4.5+i*0.6)+0.022*Math.cos(2*th));
    },rzMul:0.93,shade:(t,th)=>{const rb=Math.cos(t*Math.PI*3+i*0.4),st=Math.cos(4*th+t*4.5+i*0.6);
      return 0.48+0.52*clamp(0.50+0.62*rb+0.30*st,0,1);}});
    addRigid(xform(g,restM[B['tail'+i]]),'tail'+i,'flesh');
    // dorsal fin spine on local +Z (upward)
    const rr=mix(R0,R1,0.55);
    const fg=sweep([[0,0.30*L,rr*0.85],[0,0.50*L,rr*1.55],[0,0.80*L,rr*1.8+0.05]],
      [0.032-i*0.0008,0.022,0.002],{R:9,K:8,ref:[1,0,0],rxMul:1.35,rzMul:0.55,shade:0.94});
    addRigid(xform(fg,restM[B['tail'+i]]),'tail'+i,'flesh');
  }
  // tail blade
  {
    const bLen=TAIL_BLADE_L;
    const g=loftL({y0:-0.03,y1:bLen,R:18,K:14,r:(t,th)=>{
      const base=sampleTable([0,0.12,0.35,0.62,0.85,1],[0.036,0.062,0.078,0.058,0.028,0.002],t);
      return base*(1+0.05*Math.cos(t*Math.PI*4)+0.03*Math.cos(3*th+t*4));
    },rzMul:0.62,cz:(t)=>0.05*t*t*(bLen/0.34),shade:(t)=>1.0-0.42*t*t});
    addRigid(xform(g,restM[B.tailBlade]),'tailBlade','claw');
  }
}

function mergeSkinnedParts(list){
  const byMat = new Map();
  for (const part of list){
    let bucket = byMat.get(part.mat);
    if (!bucket){
      bucket = { pos: [], nrm: [], shade: [], bi: [], w: [], idx: [], vcount: 0 };
      byMat.set(part.mat, bucket);
    }
    const g = part.geo, base = bucket.vcount;
    for (let i = 0; i < g.pos.length; i++) bucket.pos.push(g.pos[i]);
    for (let i = 0; i < g.nrm.length; i++) bucket.nrm.push(g.nrm[i]);
    for (let i = 0; i < g.shade.length; i++) bucket.shade.push(g.shade[i]);
    for (let i = 0; i < g.idx.length; i++) bucket.idx.push(g.idx[i] + base);
    for (let i = 0; i < part.w.length; i++) bucket.w.push(part.w[i]);
    for (let i = 0; i < part.w.length / 4; i++){
      bucket.bi.push(part.bi[0] ?? 0, part.bi[1] ?? 0, part.bi[2] ?? 0, part.bi[3] ?? 0);
    }
    bucket.vcount += g.pos.length / 3;
  }
  const out = [];
  for (const [mat, b] of byMat){
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
    const colors = new Float32Array(b.vcount * 3);
    for (let i = 0; i < b.vcount; i++){
      const s = b.shade[i] ?? 1;
      colors[i*3] = s; colors[i*3+1] = s; colors[i*3+2] = s;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(b.bi, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(b.w, 4));
    const IndexArray = b.vcount > 65535 ? Uint32Array : Uint16Array;
    geo.setIndex(new THREE.BufferAttribute(new IndexArray(b.idx), 1));
    geo.computeBoundingSphere();
    out.push({ mat, geometry: geo });
  }
  return out;
}

let MODEL_DATA = null;
function getModelData(){
  if (MODEL_DATA) return MODEL_DATA;
  parts = [];
  totalVerts = 0;
  buildMeshes();
  const merged = mergeSkinnedParts(parts);
  parts = [];
  MODEL_DATA = { buckets: merged };
  return MODEL_DATA;
}

const MODEL_SCALE = 0.85;
const LATCH_MATERIAL_KEYS = {
  flesh: 'latchFlesh',
  pale: 'latchPale',
  membrane: 'latchMembrane',
  lung: 'latchLung',
  claw: 'latchClaw',
  tendon: 'latchTendon',
};
const LEG_BONE_NAMES = LEGS.map((L) => ({
  coxa: L.coxa, femur: L.femur, tibia: L.tibia, claw: L.claw,
  side: L.side, sign: L.sign, pair: L.pair,
  P3: L.P3, L1: L.L1, L2: L.L2, L3: L.L3, pole: L.pole, clawRel: L.clawRel,
}));

export function createLatchlingRig(mats, id = 1) {
  const data = getModelData();
  const root = new THREE.Group();
  const inner = new THREE.Group();
  // Original model faces +Z; Hull Punch actors face local -Z.
  inner.rotation.y = Math.PI;
  inner.scale.setScalar(MODEL_SCALE);
  root.add(inner);

  const matMap = {};
  for (const [key, matName] of Object.entries(LATCH_MATERIAL_KEYS)) matMap[key] = mats[matName];

  const boneGroups = new Array(NB);
  for (let i = 0; i < NB; i++) {
    const g = new THREE.Group();
    g.position.set(restP[i][0], restP[i][1], restP[i][2]);
    g.quaternion.set(restQ[i][0], restQ[i][1], restQ[i][2], restQ[i][3]);
    inner.add(g);
    boneGroups[i] = g;
  }
  inner.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(boneGroups);
  skeleton.calculateInverses();

  for (const part of data.buckets) {
    const mesh = new THREE.SkinnedMesh(part.geometry, matMap[part.mat] || mats.latchFlesh);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    inner.add(mesh);
    mesh.bind(skeleton, inner.matrixWorld.clone());
  }

  const worldM = new Array(NB), worldQ = new Array(NB), worldP = new Array(NB);
  let P = poseIdle(0);
  let timeState = 0;
  const state = { walkT: ((id * 0.37) % 2), time: 0 };

  function blendPoseToward(T, a){
    for (const k of POSE_KEYS){
      if (typeof P[k] === 'number') P[k] += (T[k] - P[k]) * a;
      else {
        const pa = P[k], ta = T[k];
        for (let i = 0; i < pa.length; i++) pa[i] += (ta[i] - pa[i]) * a;
      }
    }
  }

  function fk(i, dq, overridePos){
    const b = bones[i];
    let pos, q;
    if (b.parent < 0) {
      pos = b.localPos.slice();
      q = dq || IDQ;
    } else {
      pos = M4.point(worldM[b.parent], overridePos || b.localPos);
      q = Q.mul(Q.mul(worldQ[b.parent], dq || IDQ), b.localRestQ);
    }
    worldQ[i] = q; worldP[i] = pos; worldM[i] = Q.toM4(q, pos);
    return i;
  }
  function fkPre(i, dq, overridePos){
    const b = bones[i];
    const pos = M4.point(worldM[b.parent], overridePos || b.localPos);
    const q = Q.mul(worldQ[b.parent], Q.mul(dq || IDQ, b.localRestQ));
    worldQ[i] = q; worldP[i] = pos; worldM[i] = Q.toM4(q, pos);
  }

  function updateSkeleton(t){
    const rq = Q.mul(Q.qy(P.rootYaw), Q.mul(Q.qx(P.rootPitch), Q.qz(P.rootRoll)));
    const rp = [P.rootX, P.rootY + 0.45, P.rootZ];
    worldQ[0] = rq; worldP[0] = rp; worldM[0] = Q.toM4(rq, rp);
    fk(B.body0, Q.mul(Q.qx(P.b0p), Q.mul(Q.qz(P.b0r), Q.qy(P.b0y))));
    fk(B.body1, Q.mul(Q.qx(P.b1p), Q.mul(Q.qz(P.b1r), Q.qy(P.b1y))));
    fk(B.body2, Q.mul(Q.qx(P.b2p), Q.mul(Q.qz(P.b2r), Q.qy(P.b2y))));
    fk(B.thorax, Q.mul(Q.qx(P.thp), Q.mul(Q.qz(P.thr), Q.qy(P.thy))));
    fkPre(B.hoodR, Q.mul(Q.qy(P.hoodO), Q.qx(P.hoodP)));
    fkPre(B.hoodL, Q.mul(Q.qy(-P.hoodO), Q.qx(P.hoodP)));
    {
      const b = bones[B.prob];
      const off = Q.rot(Q.inv(restQ[B.thorax]), [0, -0.045, 0.36 * P.probE]);
      fkPre(B.prob, Q.qx(P.probP), V.add(b.localPos, off));
    }
    for (const nm of ['lungR', 'lungL']) {
      const i = B[nm];
      fk(i);
      const L = P.lung;
      worldM[i] = M4.scaleLocal(worldM[i], 1 + 0.05 * L, 1 + 0.14 * L, 1 + 0.12 * L);
    }
    for (const LB of LEG_BONE_NAMES) {
      const k = LB.side * 4 + LB.pair, s = LB.sign;
      const iC = B[LB.coxa], iF = B[LB.femur], iT = B[LB.tibia], iK = B[LB.claw];
      fk(iC, IDQ);
      const A = M4.point(worldM[iC], [0, bones[iC].length, 0]);
      const T = [LB.P3[0] + P.ldx[k], LB.P3[1] + P.ldy[k], LB.P3[2] + P.ldz[k]];
      const pole = Q.rot(worldQ[0], LB.pole);
      const r = solveIK(A, T, LB.L1, LB.L2, pole);
      const qU = Q.basis(r.dirU, [0, 0, 1]), qL = Q.basis(r.dirL, [0, 0, 1]);
      worldQ[iF] = qU; worldP[iF] = A; worldM[iF] = Q.toM4(qU, A);
      worldQ[iT] = qL; worldP[iT] = r.B; worldM[iT] = Q.toM4(qL, r.B);
      const dqK = Q.qx(P.lp[k]);
      const qK = Q.mul(qL, Q.mul(dqK, LB.clawRel));
      worldQ[iK] = qK; worldP[iK] = r.C; worldM[iK] = Q.toM4(qK, r.C);
    }
    for (let i = 0; i < TAIL_N; i++) {
      const u = i / (TAIL_N - 1);
      const bendZ = P.tAmp * (0.25 + 0.75 * u) * Math.sin(t * P.tSpeed - i * 0.55 + P.tPhase);
      const bendX = P.tAmp * 0.35 * (0.25 + 0.75 * u) * Math.sin(t * P.tSpeed * 0.8 - i * 0.47 + 1.2 + P.tPhase)
        + P.tLift * (0.30 + 0.70 * u) + P.tCurl * (0.35 + 0.65 * u);
      fk(B['tail' + i], Q.mul(Q.qx(bendX), Q.mul(Q.qz(bendZ), Q.qy(bendZ * 0.35))));
    }
    {
      const ph = t * P.tSpeed - 6.6 + P.tPhase;
      fk(B.tailBlade, Q.mul(Q.qx(P.tCurl * 0.9 + P.tLift * 0.6 + 0.25 * P.tAmp * Math.sin(ph)),
        Q.qz(0.6 * P.tAmp * Math.sin(ph - 0.5))));
    }
  }

  function syncBones() {
    const L = P.lung;
    const lsx = 1 + 0.05 * L, lsy = 1 + 0.14 * L, lsz = 1 + 0.12 * L;
    for (let i = 0; i < NB; i++) {
      const p = worldP[i], q = worldQ[i], g = boneGroups[i];
      g.position.set(p[0], p[1], p[2]);
      g.quaternion.set(q[0], q[1], q[2], q[3]);
      if (i === B.lungR || i === B.lungL) g.scale.set(lsx, lsy, lsz);
      else g.scale.set(1, 1, 1);
    }
  }

  P = poseIdle(0);
  updateSkeleton(0);
  syncBones();

  return {
    root,
    anim(dt, time, s = {}) {
      const speed = s.speed || 0;
      const moving = Math.min(1, speed / 0.65);
      const hit = s.hit || 0;
      const leap = s.leap || 0;
      timeState += dt;
      state.walkT += dt * (0.12 + speed * 0.22);
      let target;
      if (leap > 0.001) {
        target = posePounce(time, leap);
      } else if (moving > 0.05) {
        target = poseSkitter(time, state.walkT);
      } else {
        target = poseIdle(time);
      }
      if (hit > 0) {
        target.rootY -= hit * 0.05;
        target.rootX += hit * 0.04;
      }
      const alpha = 1 - Math.exp(-Math.max(0, dt) * 11.0);
      if (dt > 0) blendPoseToward(target, alpha);
      updateSkeleton(time);
      syncBones();
    },
  };
}

const LEG_KEYS=['ldx','ldy','ldz','lp'];
function blankPose(){
  const p={rootX:0,rootY:0,rootZ:0,rootPitch:0,rootYaw:0,rootRoll:0,
    b0p:0,b0r:0,b0y:0, b1p:0,b1r:0,b1y:0, b2p:0,b2r:0,b2y:0, thp:0,thr:0,thy:0,
    hoodO:0.06,hoodP:0, probE:0.04,probP:0, lung:0.35,
    tAmp:0.10,tCurl:0.03,tSpeed:1.15,tPhase:0,tLift:0};
  for(const k of LEG_KEYS)p[k]=new Float64Array(8);
  return p;
}

function pulse(t,t0,t1,t2,t3){
  if(t<t0||t>=t3)return 0;
  if(t<t1)return sstep(t0,t1,t);
  if(t<t2)return 1;
  return 1-sstep(t2,t3,t);
}
function poseIdle(t){
  const p=blankPose(),s=Math.sin;
  p.rootY=0.012*s(t*1.15)+0.004*s(t*2.6);
  p.rootX=0.015*s(t*0.27+1.0);p.rootZ=0.02*s(t*0.33);
  p.rootPitch=0.018*s(t*1.15+0.4);p.rootRoll=0.018*s(t*0.43+0.2);
  p.b0y=0.045*s(t*0.21);p.b1y=0.030*s(t*0.25+0.5);p.b2y=-0.025*s(t*0.25+1.0);
  p.b1p=0.020*s(t*1.15+0.5);p.b2p=0.018*s(t*1.15+0.8);p.thp=0.030*s(t*1.15+1.1);
  p.b1r=0.020*s(t*0.45+0.3);p.b2r=0.020*s(t*0.6);
  p.lung=0.5+0.45*s(t*1.15-0.5);
  p.hoodO=0.06+0.045*s(t*0.62)+0.02*s(t*1.7);
  p.hoodP=0.02*s(t*0.8+0.4);
  p.probE=0.04+0.035*s(t*0.75+0.3);p.probP=0.05*s(t*0.75+0.8);
  p.tAmp=0.105+0.02*s(t*0.4);p.tSpeed=1.15;p.tPhase=t*0.28;
  p.tCurl=0.02+0.025*s(t*0.5+0.4);p.tLift=0.05*s(t*0.62);
  for(let side=0;side<2;side++){
    for(let i=0;i<4;i++){
      const k=side*4+i;
      p.ldy[k]=0.008*s(t*0.9+i*1.3+side);
      p.ldx[k]=0.012*s(t*0.8+i*0.9+side*0.6);
      p.lp[k]=0.04*s(t*1.1+i*1.7);
    }
    const tap=Math.pow(Math.max(0,Math.sin(t*0.75+side*2.1)),6);
    p.ldy[side*4+3]+=0.09*tap;p.lp[side*4+3]+=-0.26*tap;p.ldz[side*4+3]+=0.03*tap;
  }
  return p;
}
function poseSkitter(t,st){
  const p=blankPose(),s=Math.sin,c=Math.cos;
  const PER=0.46,w=TAU/PER,ph0=st*w;
  p.rootY=0.022+0.028*c(2*ph0);p.rootZ=0.06*s(2*ph0);p.rootX=0.038*s(ph0+0.5);
  p.rootRoll=0.075*s(ph0);p.rootYaw=0.08*s(ph0+0.3);p.rootPitch=0.028*s(2*ph0+0.6);
  p.b0y=0.075*s(ph0);p.b1y=-0.06*s(ph0+0.5);p.b2y=-0.04*s(ph0+0.9);p.thy=0.06*s(ph0+1.2);
  p.b0r=0.04*s(ph0+0.4);p.b1r=0.03*s(ph0+0.8);p.thp=0.04*c(2*ph0);
  p.lung=0.55+0.42*c(2*ph0);
  p.hoodO=0.13+0.09*s(2*ph0+0.5);p.hoodP=0.04*s(2*ph0);
  p.probE=0.08+0.045*s(2*ph0);p.probP=0.07;
  p.tAmp=0.22;p.tSpeed=3.1;p.tPhase=0;p.tCurl=0.03+0.08*s(ph0+0.6);p.tLift=0.12+0.07*s(ph0);
  for(let side=0;side<2;side++){
    const sgn=side?1:-1;
    for(let i=0;i<4;i++){
      const k=side*4+i,ph=ph0-(i*1.02+side*0.52);
      const sw=s(ph),amt=Math.max(0,sw),cyc=c(ph);
      p.ldy[k]=0.20*Math.pow(amt,1.2);
      p.ldz[k]=0.13*cyc;
      p.ldx[k]=sgn*(0.03+0.045*amt);
      p.lp[k]=-0.52*amt+0.28*cyc;
    }
  }
  return p;
}
function posePounce(t,st){
  const p=poseIdle(t),s=Math.sin;
  const coil=pulse(st,0.0,0.38,0.55,0.80);
  const air=pulse(st,0.62,0.86,1.22,1.56);
  const land=pulse(st,1.44,1.66,1.78,2.12);
  const open=pulse(st,0.60,0.80,1.20,1.50);
  const rootX=0.02*air,rootY=-0.17*coil+0.32*air-0.10*land,rootZ=-0.10*coil+0.66*air+0.05*land;
  p.rootX=rootX;p.rootY+=rootY;p.rootZ+=rootZ;
  p.rootPitch=0.09*coil-0.16*air+0.08*land;
  p.rootRoll=0.03*s(st*3.0)*air;
  p.b0p=-0.07*coil+0.06*air;
  p.b1p=0.10*coil-0.10*air+0.05*land;
  p.b2p=0.12*coil-0.08*air;
  p.thp=0.10*coil-0.10*air+0.08*land;
  p.b1r=0.025*s(st*2.4+0.5)*air;p.b2r=0.025*s(st*2.0)*air;
  p.lung=0.35+0.55*coil-0.15*air;
  p.hoodO=0.06+0.14*coil+0.58*open-0.04*land;
  p.hoodP=-0.05*coil-0.16*open+0.06*land;
  p.probE=0.04+0.30*open+0.22*air;
  p.probP=0.05+0.12*open+0.08*air;
  p.tAmp=0.10+0.10*air;p.tSpeed=1.15+1.4*air;p.tPhase=st*0.3;
  p.tCurl=0.03+0.18*coil-0.10*air;p.tLift=-0.10*coil+0.20*air;
  const follow=air*0.95+land*0.4;
  for(let side=0;side<2;side++){
    const sgn=side?1:-1;
    for(let i=0;i<4;i++){
      const k=side*4+i,front=i>1?1:0;
      let dx=-sgn*0.05*coil+sgn*(0.14+0.035*i)*air+sgn*0.05*land;
      let dz=(i<2?0.04:-0.04)*coil+(i<2?-0.16:0.16)*air;
      let dy=0.26*air+0.03*coil;
      let lp=0.15*coil-0.45*air-0.10*land;
      p.ldx[k]+=dx+rootX*follow;p.ldy[k]+=dy+rootY*follow;p.ldz[k]+=dz+rootZ*follow;p.lp[k]+=lp;
    }
  }
  return p;
}
function poseClamp(t,st){
  const p=poseIdle(t),s=Math.sin;
  const rise=pulse(st,0.0,0.65,2.95,3.45);
  const grab=pulse(st,0.25,0.72,2.90,3.40);
  const open=pulse(st,0.22,0.68,1.10,1.42);
  const clampP=pulse(st,1.25,1.60,2.95,3.35);
  const push=pulse(st,1.60,1.95,2.45,2.90);
  const trem=clampP*(0.5+0.5*s(st*22));
  const rootX=0.015*s(st*13)*clampP,rootY=0.20*rise+0.012*trem*s(st*17),rootZ=0.24*rise;
  p.rootX+=rootX;p.rootY+=rootY;p.rootZ+=rootZ;
  p.rootPitch=0.07*rise+0.02*s(st*15)*clampP;
  p.rootYaw=0.04*s(st*0.5)*rise;
  p.rootRoll=0.02*s(st*9)*clampP;
  p.b0p=0.10*rise+0.03*clampP;
  p.b1p=0.08*rise-0.04*clampP;
  p.b2p=-0.06*clampP+0.02*s(st*15)*clampP;
  p.thp=0.12*clampP+0.03*s(st*19)*clampP;
  p.b1y=0.05*s(st*0.7)*rise;
  p.lung=0.5+0.5*s(st*3.1);
  p.hoodO=0.06+0.62*open-0.02*clampP-0.01*trem;
  p.hoodP=0.02-0.20*open+0.10*clampP+0.02*s(st*24)*clampP;
  p.probE=0.04+0.15*open+0.80*push*(0.85+0.15*s(st*9));
  p.probP=0.06+0.10*open+0.32*push+0.03*s(st*12)*push;
  p.tAmp=0.10+0.06*rise;p.tSpeed=1.15+0.8*clampP;p.tPhase=st*0.2;
  p.tCurl=0.03+0.14*rise+0.06*clampP;p.tLift=0.10*rise-0.05*clampP;
  const follow=rise*0.75;
  for(let side=0;side<2;side++){
    const sgn=side?1:-1;
    for(let i=0;i<4;i++){
      const k=side*4+i;
      let dx=sgn*0.03*rise,dy=0,dz=-0.06*rise,lp=0;
      if(i===3){ // front pair reaches and wraps
        dx=-sgn*(0.22*grab+0.06*clampP);
        dz=0.32*grab+0.12*clampP;
        dy=0.24*grab+0.04*clampP+0.025*trem*s(st*11+side);
        lp=0.20*grab-0.55*clampP-0.05*trem*s(st*25+side);
      }else if(i===2){dx+=sgn*0.10*rise;dy+=0.05*rise;lp+=0.20*clampP;}
      else{dx+=sgn*0.08*rise;dz+=-0.12*rise;lp+=-0.15*clampP;}
      p.ldx[k]+=dx+rootX*follow;p.ldy[k]+=dy+rootY*follow;p.ldz[k]+=dz+rootZ*follow;p.lp[k]+=lp;
    }
  }
  return p;
}

const POSE_KEYS = Object.keys(blankPose());
